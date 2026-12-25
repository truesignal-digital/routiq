import {
  ledgerEntryStatuses,
  periodCode,
  periodDetailResponse,
  type PeriodDetailResponse,
} from "@routiq/contracts";
import { and, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import { currentPeriodCode } from "../commands/periods.js";
import type { Db } from "../db/client.js";
import {
  auditEvents,
  categories,
  financialEntries,
  financialPostings,
  postingPeriods,
  principals,
  workspaces,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { toActor } from "./actors.js";
import { defineRead } from "./define-read.js";
import { eventCountSql } from "./entry-cancellation.js";
import { ordinaryEntrySql } from "./entry-kind.js";
import { unfinishedByMonth } from "./finance.js";
import { entryJoin, postedLineConditions } from "./finance-overview.js";
import { readableEntrySql } from "./money-scope.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";
import { workspaceTimezone } from "./workspace-day.js";

const CLOSED = "posting_period.locked";
const REOPENED = "posting_period.reopened";

const cancelled = alias(financialEntries, "cancelled");

async function loadPeriod(tx: TenantTx, auth: AuthContext, month: string): Promise<PeriodDetailResponse> {
  const current = currentPeriodCode(new Date(), await workspaceTimezone(tx, auth.workspaceId));
  const [row] = await tx
    .select()
    .from(postingPeriods)
    .where(and(eq(postingPeriods.workspaceId, auth.workspaceId), eq(postingPeriods.periodCode, month)));
  // The current month is a month before its first entry gives it a row.
  if (row === undefined && month !== current) throw notFound();

  const [workspace] = await tx
    .select({ currency: workspaces.defaultCurrency })
    .from(workspaces)
    .where(eq(workspaces.id, auth.workspaceId));
  const currency = workspace?.currency ?? "XAF";
  const ledger: SQL[] = [ordinaryEntrySql(), inArray(financialEntries.status, [...ledgerEntryStatuses])];
  // The month an entry was posted in, never its date: a closed month takes no
  // more postings, so its figures cannot move (ARCHITECTURE.md, period P&L).
  const posted = row === undefined ? sql`false` : eq(financialEntries.postingPeriodId, row.id);

  const datedMonth = sql<string>`to_char(${financialEntries.economicDate}, 'YYYY-MM')`;
  // Allocations move a part's cost between places and sum to zero, so
  // leaving them out changes no total and lists only money that moved.
  const counted = and(...postedLineConditions(auth, undefined, currency).posted, ordinaryEntrySql(), posted);
  const lineCategory = and(
    eq(categories.workspaceId, financialPostings.workspaceId),
    eq(categories.id, financialPostings.categoryId),
  );

  const lines = await tx
    .select({
      direction: financialEntries.direction,
      code: categories.code,
      labelFr: categories.labelFr,
      labelEn: categories.labelEn,
      amountMinor: sql<string>`sum(${financialPostings.amountMinor})::text`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .innerJoin(categories, lineCategory)
    .where(counted)
    .groupBy(financialEntries.direction, categories.code, categories.labelFr, categories.labelEn);
  let revenue = 0n;
  let expense = 0n;
  for (const line of lines) {
    if (line.direction === "REVENUE") revenue += BigInt(line.amountMinor);
    else expense += BigInt(line.amountMinor);
  }

  // What this month took back from entries posted in another one, by category.
  const takenBack = await tx
    .select({
      code: categories.code,
      datedMonth,
      amountMinor: sql<string>`sum(${financialPostings.amountMinor})::text`,
      entryIds: sql<string[]>`array_agg(distinct ${financialEntries.id}::text)`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .innerJoin(categories, lineCategory)
    .innerJoin(
      cancelled,
      and(eq(cancelled.workspaceId, financialEntries.workspaceId), eq(cancelled.id, financialEntries.reversesEntryId)),
    )
    .where(and(counted, eq(financialEntries.direction, "EXPENSE"), ne(cancelled.postingPeriodId, financialEntries.postingPeriodId)))
    .groupBy(categories.code, sql`2`)
    .orderBy(sql`2`);
  /** Named only where they are the reason: without them the category would not be below zero. */
  const cancelsIn = (code: string, spent: bigint) => {
    const back = takenBack.filter((row) => row.code === code);
    const total = back.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n);
    if (spent >= 0n || spent - total < 0n) return [];
    return back.map((row) => ({
      datedMonth: row.datedMonth,
      entryId: row.entryIds.length === 1 ? row.entryIds[0]! : null,
    }));
  };

  const [listed] = await tx
    .select({
      entries: eventCountSql,
      otherCurrency: sql<number>`count(distinct coalesce(${financialEntries.reversesEntryId}, ${financialEntries.id})) filter (where ${ne(financialEntries.currency, currency)})::integer`,
    })
    .from(financialEntries)
    .where(and(readableEntrySql(auth), ...ledger, posted));

  const [company] = await tx
    .select({ entries: eventCountSql })
    .from(financialEntries)
    .where(and(eq(financialEntries.workspaceId, auth.workspaceId), ...ledger, posted));

  const [unfinished] = await unfinishedByMonth(tx, auth, month);
  const waitingCount = unfinished?.waiting ?? 0;
  const receiptsMissingCount = unfinished?.receiptsMissing ?? 0;

  const late = await tx
    .select({ datedMonth, postedMonth: postingPeriods.periodCode, entryCount: eventCountSql })
    .from(financialEntries)
    .innerJoin(
      postingPeriods,
      and(
        eq(postingPeriods.workspaceId, financialEntries.workspaceId),
        eq(postingPeriods.id, financialEntries.postingPeriodId),
      ),
    )
    .where(
      and(
        readableEntrySql(auth),
        ...ledger,
        or(eq(postingPeriods.periodCode, month), sql`to_char(${financialEntries.economicDate}, 'YYYY-MM') = ${month}`),
        sql`${postingPeriods.periodCode} <> to_char(${financialEntries.economicDate}, 'YYYY-MM')`,
      ),
    )
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`1`, sql`2`);

  const events =
    row === undefined
      ? []
      : await tx
          .select({
            id: auditEvents.id,
            eventType: auditEvents.eventType,
            occurredAt: auditEvents.occurredAt,
            reason: sql<string | null>`${auditEvents.afterState} ->> 'reason'`,
            principalId: auditEvents.tenantActorPrincipalId,
            displayName: principals.displayName,
            scope: auditEvents.scope,
          })
          .from(auditEvents)
          .leftJoin(principals, eq(principals.id, auditEvents.tenantActorPrincipalId))
          .where(
            and(
              eq(auditEvents.workspaceId, auth.workspaceId),
              eq(auditEvents.entityType, "posting_period"),
              eq(auditEvents.entityId, row.id),
              inArray(auditEvents.eventType, [CLOSED, REOPENED]),
            ),
          )
          .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id));

  return {
    periodCode: month,
    status: row?.status ?? "OPEN",
    lockedAt: row?.lockedAt?.toISOString() ?? null,
    entryCount: company?.entries ?? 0,
    rowVersion: row?.rowVersion ?? 0,
    currentPeriodCode: current,
    currency,
    revenueMinor: serializeMinor(revenue),
    expenseMinor: serializeMinor(expense),
    profitMinor: serializeMinor(revenue - expense),
    categories: lines
      .filter((line) => line.direction === "EXPENSE")
      .map(({ code, labelFr, labelEn, amountMinor }) => ({
        code,
        labelFr,
        labelEn,
        expenseMinor: serializeMinor(BigInt(amountMinor)),
        cancels: cancelsIn(code, BigInt(amountMinor)),
      }))
      .filter((category) => category.expenseMinor !== 0)
      .sort((a, b) => b.expenseMinor - a.expenseMinor || a.code.localeCompare(b.code)),
    readableEntryCount: listed?.entries ?? 0,
    otherCurrencyEntries: listed?.otherCurrency ?? 0,
    waitingCount,
    receiptsMissingCount,
    elsewhere: {
      waitingCount: waitingCount - (unfinished?.readableWaiting ?? 0),
      receiptsMissingCount: receiptsMissingCount - (unfinished?.readableReceiptsMissing ?? 0),
    },
    late,
    events: events.map((event) => ({
      id: event.id,
      kind: event.eventType === CLOSED ? "CLOSED" : "REOPENED",
      occurredAt: event.occurredAt.toISOString(),
      actor: toActor(event),
      reason: event.reason,
    })),
  };
}

/**
 * One accounting month opened (#890): its result, where the money went, what
 * still blocks closing, and who closed or reopened it. For the two roles that
 * may close a month.
 */
export function registerFinancePeriodReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth): void {
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/finance/periods/:periodCode",
      module: "FINANCE",
      roles: ["DIRECTOR", "FINANCE"],
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const month = periodCode.safeParse((req.params as { periodCode?: string }).periodCode);
      if (!month.success) throw invalidRequest();
      return periodDetailResponse.parse(await read((tx) => loadPeriod(tx, auth, month.data)));
    },
  );
}
