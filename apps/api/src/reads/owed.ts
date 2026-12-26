import {
  OWED_KINDS,
  OWED_READER_ROLES,
  owedDetailResponse,
  owedQuery,
  owedResponse,
  paymentListQuery,
  paymentListResponse,
  SETTLEMENT_RECORDER_ROLES,
  settlementPeopleResponse,
  type OwedKind,
  type OwedQuery,
  type PaymentListQuery,
} from "@routiq/contracts";
import { and, asc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import {
  assets,
  expenseSettlements,
  financialEntries,
  financialPostings,
  memberships,
  payments,
  persons,
  principals,
  workOrders,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { afterKeyset, decodeColumnCursor, encodeKeysetCursor, keysetOrderBy, microsecondKey, timestampKeyset } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { likePattern } from "./like-pattern.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";
import {
  loadSettlementFacts,
  owedKind,
  presentSettlement,
  readableSettlementSql,
  settlementFacts,
  settlementStates,
  toFacts,
} from "./settlements.js";

const SINCE = timestampKeyset(expenseSettlements.createdAt);
const RECORDED = timestampKeyset(payments.createdAt);
const LAST_RECORDED_FIRST = { field: "recordedAt", direction: "desc" } as const;
const cancellations = alias(payments, "payment_cancellations");

export interface SettledRepair {
  entryId: string;
  asset: { id: string; assetCode: string } | null;
  workOrder: { id: string; number: number | null; description: string } | null;
}

/** The repair each settlement paid for: the vehicle and work order of its first cost line. */
export async function settledRepairs(
  tx: TenantTx,
  workspaceId: string,
  settlementIds: readonly string[],
): Promise<Map<string, SettledRepair>> {
  if (settlementIds.length === 0) return new Map();
  const rows = await tx
    .selectDistinctOn([financialEntries.settlementId], {
      settlementId: financialEntries.settlementId,
      entryId: financialEntries.id,
      assetId: assets.id,
      assetCode: assets.assetCode,
      workOrderId: workOrders.id,
      number: workOrders.number,
      description: workOrders.description,
    })
    .from(financialEntries)
    .innerJoin(
      financialPostings,
      and(
        eq(financialPostings.workspaceId, financialEntries.workspaceId),
        eq(financialPostings.financialEntryId, financialEntries.id),
      ),
    )
    .leftJoin(
      workOrders,
      and(
        eq(workOrders.workspaceId, financialPostings.workspaceId),
        eq(workOrders.id, financialPostings.workOrderId),
      ),
    )
    .leftJoin(
      assets,
      and(
        eq(assets.workspaceId, financialPostings.workspaceId),
        sql`${assets.id} = coalesce(${financialPostings.assetId}, ${workOrders.assetId})`,
      ),
    )
    .where(
      and(
        eq(financialEntries.workspaceId, workspaceId),
        inArray(financialEntries.settlementId, [...settlementIds]),
        isNull(financialEntries.reversesEntryId),
      ),
    )
    .orderBy(
      asc(financialEntries.settlementId),
      asc(financialEntries.createdAt),
      asc(financialEntries.entryNumber),
      asc(financialPostings.lineNo),
    );
  return new Map(
    rows.map((row) => [
      row.settlementId!,
      {
        entryId: row.entryId,
        asset: row.assetId === null ? null : { id: row.assetId, assetCode: row.assetCode! },
        workOrder:
          row.workOrderId === null
            ? null
            : { id: row.workOrderId, number: row.number, description: row.description! },
      },
    ]),
  );
}

/** On one of the settlement's cost lines; `condition` reads `posting`, `job` and `vehicle`. */
function onACostLine(condition: SQL): SQL {
  return sql`exists (
    select 1 from financial_entries cost
    join financial_postings posting
      on posting.workspace_id = cost.workspace_id and posting.financial_entry_id = cost.id
    left join work_orders job on job.workspace_id = posting.workspace_id and job.id = posting.work_order_id
    left join assets vehicle
      on vehicle.workspace_id = posting.workspace_id and vehicle.id = coalesce(posting.asset_id, job.asset_id)
    where cost.workspace_id = ${expenseSettlements.workspaceId}
      and cost.settlement_id = ${expenseSettlements.id}
      and ${condition}
  )`;
}

function kindSql(owed: SQL, kind: OwedKind): SQL {
  if (kind === "TAKE_BACK") return sql`${owed} < 0`;
  return kind === "PAY"
    ? sql`${owed} > 0 and ${expenseSettlements.paidBy} = 'NOT_PAID'`
    : sql`${owed} > 0 and ${expenseSettlements.paidBy} <> 'NOT_PAID'`;
}

async function loadOwed(tx: TenantTx, auth: AuthContext, query: OwedQuery) {
  const { query: facts, owed, concerned, partyName, scope } = settlementFacts(tx, auth.workspaceId);
  const sort = query.sort ?? { field: "since" as const, direction: "asc" as const };
  const cursor = query.cursor === undefined ? undefined : decodeColumnCursor(query.cursor, sort, SINCE);
  if (query.cursor !== undefined && cursor === undefined) throw invalidRequest();

  const kept = and(
    scope,
    readableSettlementSql(auth, concerned),
    sql`${owed} <> 0`,
    ...(query.branchId === undefined ? [] : [eq(expenseSettlements.branchId, query.branchId)]),
    ...(query.kind === undefined ? [] : [kindSql(owed, query.kind)]),
    ...(query.assetId === undefined ? [] : [onACostLine(sql`vehicle.id = ${query.assetId}`)]),
    ...(query.q === undefined
      ? []
      : [
          sql`(${partyName} ilike ${likePattern(query.q)} or ${onACostLine(
            sql`(vehicle.asset_code ilike ${likePattern(query.q)} or job.description ilike ${likePattern(query.q)})`,
          )})`,
        ]),
  );
  const page = facts.$dynamic();
  const rows = await page
    .where(and(kept, ...(cursor === undefined ? [] : [afterKeyset(SINCE, sort.direction, expenseSettlements.id, cursor)])))
    .orderBy(...keysetOrderBy(SINCE, sort.direction, expenseSettlements.id))
    .limit(query.limit + 1);
  const shown = rows.slice(0, query.limit);
  const last = shown.at(-1);
  const repairs = await settledRepairs(tx, auth.workspaceId, shown.map((row) => row.id));

  const every = await settlementFacts(tx, auth.workspaceId).query.where(kept);
  const totals = new Map<string, { kind: OwedKind; currency: string; count: number; amount: bigint }>();
  for (const row of every) {
    const kind = owedKind(row.paidBy, row.owedMinor)!;
    const key = `${kind}:${row.currency}`;
    const total = totals.get(key) ?? { kind, currency: row.currency, count: 0, amount: 0n };
    total.count += 1;
    total.amount += row.owedMinor < 0n ? -row.owedMinor : row.owedMinor;
    totals.set(key, total);
  }

  return {
    items: shown.map((row) => ({ ...presentSettlement(auth, toFacts(row)), ...repairs.get(row.id)! })),
    nextCursor: rows.length > query.limit && last ? encodeKeysetCursor(sort, last.sinceKey, last.id) : null,
    // In one fixed order: a payment must not make the cards change places.
    totals: [...totals.values()]
      .sort((a, b) => OWED_KINDS.indexOf(a.kind) - OWED_KINDS.indexOf(b.kind) || a.currency.localeCompare(b.currency))
      .map(({ amount, ...total }) => ({ ...total, amountMinor: serializeMinor(amount) })),
  };
}

/** The payments themselves, without the rows that cancel one: those only mark the payment they cancel. */
async function loadPayments(tx: TenantTx, auth: AuthContext, query: PaymentListQuery) {
  const cursor =
    query.cursor === undefined ? undefined : decodeColumnCursor(query.cursor, LAST_RECORDED_FIRST, RECORDED);
  if (query.cursor !== undefined && cursor === undefined) throw invalidRequest();
  const { query: facts, concerned, scope } = settlementFacts(tx, auth.workspaceId);
  const readable = facts.where(and(scope, readableSettlementSql(auth, concerned))).as("readable_settlement");
  const pattern = query.search === undefined || query.search === "" ? undefined : likePattern(query.search);
  const rows = await tx
    .select({
      payment: payments,
      recordedKey: microsecondKey(payments.createdAt),
      cancelled: sql<boolean>`${isNotNull(cancellations.id)}`,
    })
    .from(payments)
    .innerJoin(
      expenseSettlements,
      and(eq(expenseSettlements.workspaceId, payments.workspaceId), eq(expenseSettlements.id, payments.settlementId)),
    )
    .innerJoin(readable, eq(readable.id, payments.settlementId))
    .leftJoin(
      cancellations,
      and(eq(cancellations.workspaceId, payments.workspaceId), eq(cancellations.reversesPaymentId, payments.id)),
    )
    .where(
      and(
        eq(payments.workspaceId, auth.workspaceId),
        isNull(payments.reversesPaymentId),
        query.branchId === undefined ? undefined : eq(expenseSettlements.branchId, query.branchId),
        pattern === undefined
          ? undefined
          : or(
              ilike(readable.partyName, pattern),
              ilike(payments.reference, pattern),
              onACostLine(sql`(vehicle.asset_code ilike ${pattern} or job.description ilike ${pattern})`),
            ),
        cursor === undefined ? undefined : afterKeyset(RECORDED, "desc", payments.id, cursor),
      ),
    )
    .orderBy(...keysetOrderBy(RECORDED, "desc", payments.id))
    .limit(query.limit + 1);
  const shown = rows.slice(0, query.limit);
  const last = shown.at(-1);
  const settlementIds = [...new Set(shown.map(({ payment }) => payment.settlementId))];
  const settlements = await loadSettlementFacts(tx, auth.workspaceId, settlementIds);
  const repairs = await settledRepairs(tx, auth.workspaceId, settlementIds);
  return {
    items: shown.map(({ payment, cancelled }) => {
      const { asset, workOrder } = repairs.get(payment.settlementId)!;
      return {
        id: payment.id,
        settlementId: payment.settlementId,
        direction: payment.direction,
        amountMinor: serializeMinor(payment.amountMinor),
        currency: payment.currency,
        method: payment.method,
        paidOn: payment.paidOn,
        party: settlements.get(payment.settlementId)!.party,
        branchId: payment.branchId,
        cancelled,
        asset,
        workOrder,
      };
    }),
    nextCursor:
      rows.length > query.limit && last
        ? encodeKeysetCursor(LAST_RECORDED_FIRST, last.recordedKey, last.payment.id)
        : null,
  };
}

/** One settlement this caller may read, in their branches, a technician only their own. */
export async function readableSettlement(
  tx: TenantTx,
  auth: AuthContext,
  settlementId: string,
): Promise<boolean> {
  const { query, concerned, scope } = settlementFacts(tx, auth.workspaceId, { ids: [settlementId] });
  return (await query.where(and(scope, readableSettlementSql(auth, concerned)))).length > 0;
}

/**
 * Who may have paid for a repair (#891). Money owns this rather than reusing
 * the trips' `/v1/persons`: a company without trips still pays for repairs. A
 * technician picks among the people of their own branches.
 */
async function loadPeople(tx: TenantTx, auth: AuthContext) {
  const [me] = await tx
    .select({ name: principals.displayName })
    .from(principals)
    .where(eq(principals.id, auth.principalId));
  const rows = await tx
    .select({ personId: persons.id, name: persons.displayName, principalId: memberships.principalId })
    .from(persons)
    .leftJoin(
      memberships,
      and(eq(memberships.workspaceId, persons.workspaceId), eq(memberships.id, persons.membershipId)),
    )
    .where(
      and(
        eq(persons.workspaceId, auth.workspaceId),
        eq(persons.active, true),
        ...(auth.branchScope === "ALL" ? [] : [inArray(persons.branchId, auth.branchScope)]),
      ),
    )
    .orderBy(asc(persons.displayName), asc(persons.id));
  const own = rows.find((row) => row.principalId === auth.principalId);
  return {
    me: { personId: own?.personId ?? null, name: own?.name ?? me?.name ?? "" },
    people: rows.filter((row) => row !== own).map(({ personId, name }) => ({ personId, name })),
  };
}

export function registerOwedReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/owed", module: "FINANCE", roles: OWED_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const query = owedQuery.safeParse(req.query);
      if (!query.success) throw invalidRequest();
      return owedResponse.parse(await read((tx) => loadOwed(tx, auth, query.data)));
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/owed/:settlementId", module: "FINANCE", roles: OWED_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const params = z.object({ settlementId: z.uuid() }).safeParse(req.params);
      if (!params.success) throw invalidRequest();
      const { settlementId } = params.data;
      return owedDetailResponse.parse(
        await read(async (tx) => {
          if (!(await readableSettlement(tx, auth, settlementId))) throw notFound();
          const [state] = await settlementStates(tx, auth, [settlementId]);
          const repair = (await settledRepairs(tx, auth.workspaceId, [settlementId])).get(settlementId);
          return { ...state, ...repair };
        }),
      );
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/finance/payments", module: "FINANCE", roles: OWED_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const query = paymentListQuery.safeParse(req.query);
      if (!query.success) throw invalidRequest();
      return paymentListResponse.parse(await read((tx) => loadPayments(tx, auth, query.data)));
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/finance/settlement-people",
      module: "FINANCE",
      roles: SETTLEMENT_RECORDER_ROLES,
      branchScope: "per-record",
    },
    async ({ auth, read }) => settlementPeopleResponse.parse(await read((tx) => loadPeople(tx, auth))),
  );
}
