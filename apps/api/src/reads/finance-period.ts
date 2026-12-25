import {
  ledgerEntryStatuses,
  periodCode,
  periodDetailResponse,
  type PeriodDetailResponse,
} from "@routiq/contracts";
import { and, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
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
import { addDays, currentBusinessDate } from "./business-date.js";
import { defineRead } from "./define-read.js";
import { entryEvidenceMissingSql } from "./entry-evidence.js";
import { ordinaryEntrySql } from "./entry-kind.js";
import { monthBounds } from "./finance.js";
import { entryJoin, postedLineConditions, within, type DateWindow } from "./finance-overview.js";
import { readableEntrySql } from "./money-scope.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";
import { workspaceTimezone } from "./workspace-day.js";

const CLOSED = "posting_period.locked";
const REOPENED = "posting_period.reopened";

/** An entry and its cancellation are one row of the list, so they count once. */
const eventCount = sql<number>`count(distinct coalesce(${financialEntries.reversesEntryId}, ${financialEntries.id}))::integer`;

async function loadPeriod(tx: TenantTx, auth: AuthContext, month: string): Promise<PeriodDetailResponse> {
  const now = new Date();
  const timezone = await workspaceTimezone(tx, auth.workspaceId);
  const current = currentPeriodCode(now, timezone);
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
  const bounds = monthBounds(month);
  const whole: DateWindow = { from: bounds.from, to: addDays(bounds.to, -1) };
  const window: DateWindow = month === current ? { from: whole.from, to: currentBusinessDate(now, timezone) } : whole;
  const ledger: SQL[] = [
    readableEntrySql(auth),
    ordinaryEntrySql(),
    inArray(financialEntries.status, [...ledgerEntryStatuses]),
  ];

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
    .innerJoin(
      categories,
      and(eq(categories.workspaceId, financialPostings.workspaceId), eq(categories.id, financialPostings.categoryId)),
    )
    // Allocations move a part's cost between places and sum to zero, so
    // leaving them out changes no total and lists only money that moved.
    .where(and(...postedLineConditions(auth, undefined, currency).posted, ordinaryEntrySql(), within(window)))
    .groupBy(financialEntries.direction, categories.code, categories.labelFr, categories.labelEn);
  let revenue = 0n;
  let expense = 0n;
  for (const line of lines) {
    if (line.direction === "REVENUE") revenue += BigInt(line.amountMinor);
    else expense += BigInt(line.amountMinor);
  }

  const [dated] = await tx
    .select({
      entries: eventCount,
      otherCurrency: sql<number>`count(distinct coalesce(${financialEntries.reversesEntryId}, ${financialEntries.id})) filter (where ${ne(financialEntries.currency, currency)})::integer`,
    })
    .from(financialEntries)
    .where(and(...ledger, within(window)));

  const [counted] =
    row === undefined
      ? []
      : await tx
          .select({ entries: sql<number>`count(*)::integer` })
          .from(financialEntries)
          .where(and(...ledger, eq(financialEntries.postingPeriodId, row.id)));

  const [unfinished] = await tx
    .select({
      waiting: sql<number>`count(*) filter (where ${financialEntries.status} = 'SUBMITTED')::integer`,
      receiptsMissing: sql<number>`count(*) filter (where ${entryEvidenceMissingSql()})::integer`,
    })
    .from(financialEntries)
    .where(and(readableEntrySql(auth), ordinaryEntrySql(), within(whole)));

  const datedMonth = sql<string>`to_char(${financialEntries.economicDate}, 'YYYY-MM')`;
  const late = await tx
    .select({ datedMonth, postedMonth: postingPeriods.periodCode, entryCount: eventCount })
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
        ...ledger,
        or(eq(postingPeriods.periodCode, month), within(whole)),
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
    entryCount: counted?.entries ?? 0,
    rowVersion: row?.rowVersion ?? 0,
    currentPeriodCode: current,
    ...window,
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
      }))
      .filter((category) => category.expenseMinor !== 0)
      .sort((a, b) => b.expenseMinor - a.expenseMinor || a.code.localeCompare(b.code)),
    datedEntryCount: dated?.entries ?? 0,
    otherCurrencyEntries: dated?.otherCurrency ?? 0,
    waitingCount: unfinished?.waiting ?? 0,
    receiptsMissingCount: unfinished?.receiptsMissing ?? 0,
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
