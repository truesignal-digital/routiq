import {
  PAYMENT_CANCELLER_ROLES,
  PAYMENT_RECORDER_ROLES,
  type OwedKind,
  type SettlementParty,
  type SettlementState,
} from "@routiq/contracts";
import { aliasedTable, and, asc, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import {
  commands,
  expenseSettlements,
  financialEntries,
  memberships,
  parties,
  payments,
  persons,
  principals,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { commandActors } from "./actors.js";
import { commandArtifacts } from "./record-artifacts.js";
import { serializeMinor } from "./serialize-minor.js";

const toBigInt = (value: unknown): bigint => BigInt(String(value));

/**
 * What a settlement owes (ADR-0019, docs/specs/payments.md): the one definition
 * the payment commands check against and every screen reads.
 *
 * Signed: above zero the company still gives or pays, below zero it takes cash
 * back. `posted` nets cancellations, because a reversal copies its original's
 * settlement. Cash given is compared twice on purpose. Only an approved cost
 * can make the company owe more than it gave, and only cash beyond everything
 * the person declared is to take back, so a refused line never becomes a debt.
 */
function balanceOf(tx: TenantTx, workspaceId: string, ids: readonly string[] | undefined) {
  const costs = tx
    .select({
      settlementId: financialEntries.settlementId,
      posted: sql<bigint>`coalesce(sum(${financialEntries.amountMinor}) filter (where ${financialEntries.status} in ('POSTED', 'REVERSED')), 0)::bigint`
        .mapWith(toBigInt)
        .as("posted_minor"),
      waiting: sql<bigint>`coalesce(sum(${financialEntries.amountMinor}) filter (where ${financialEntries.status} = 'SUBMITTED'), 0)::bigint`
        .mapWith(toBigInt)
        .as("waiting_minor"),
      declared: sql<bigint>`coalesce(sum(${financialEntries.amountMinor}) filter (where ${financialEntries.reversesEntryId} is null), 0)::bigint`
        .mapWith(toBigInt)
        .as("declared_minor"),
    })
    .from(financialEntries)
    .where(
      and(
        eq(financialEntries.workspaceId, workspaceId),
        isNotNull(financialEntries.settlementId),
        ...(ids === undefined ? [] : [inArray(financialEntries.settlementId, [...ids])]),
      ),
    )
    .groupBy(financialEntries.settlementId)
    .as("settlement_costs");

  const paid = tx
    .select({
      settlementId: payments.settlementId,
      net: sql<bigint>`sum(case ${payments.direction} when 'OUT' then ${payments.amountMinor} else -${payments.amountMinor} end)::bigint`
        .mapWith(toBigInt)
        .as("paid_minor"),
    })
    .from(payments)
    .where(
      and(
        eq(payments.workspaceId, workspaceId),
        ...(ids === undefined ? [] : [inArray(payments.settlementId, [...ids])]),
      ),
    )
    .groupBy(payments.settlementId)
    .as("settlement_paid");

  const net = sql<bigint>`coalesce(${paid.net}, 0)::bigint`.mapWith(toBigInt);
  const given = expenseSettlements.cashGivenMinor;
  const owed = sql<bigint>`(case
    when ${expenseSettlements.paidBy} <> 'CASH_DESK' then ${costs.posted} - ${net}
    when ${costs.waiting} > 0 then 0
    else greatest(${costs.posted} - ${given}, 0) - greatest(${given} - ${costs.declared}, 0) - ${net}
  end)::bigint`.mapWith(toBigInt);
  return { costs, paid, net, owed };
}

/** What the company would still have to give or pay with this much cost approved, before any payment. */
export function toGiveFor(
  settlement: { paidBy: string; cashGivenMinor: bigint | null },
  postedMinor: bigint,
): bigint {
  if (settlement.paidBy !== "CASH_DESK") return postedMinor;
  const short = postedMinor - (settlement.cashGivenMinor ?? 0n);
  return short > 0n ? short : 0n;
}

export function owedKind(paidBy: string, owedMinor: bigint): OwedKind | null {
  if (owedMinor === 0n) return null;
  if (owedMinor < 0n) return "TAKE_BACK";
  return paidBy === "NOT_PAID" ? "PAY" : "GIVE";
}

export interface SettlementFacts {
  id: string;
  branchId: string;
  currency: string;
  paidBy: (typeof expenseSettlements.$inferSelect)["paidBy"];
  cashGivenMinor: bigint | null;
  postedMinor: bigint;
  waitingMinor: bigint;
  paidMinor: bigint;
  /** Signed: below zero the company takes cash back. */
  owedMinor: bigint;
  since: Date;
  /** The login of the person who paid or held the cash; nobody confirms a payment to themselves. */
  concernedPrincipalId: string | null;
  party: SettlementParty;
}

/**
 * Settlements with what they owe, for a caller that has already decided which
 * ones may be read. `where` may use `owed` and `concerned`.
 */
export function settlementFacts(
  tx: TenantTx,
  workspaceId: string,
  options: { ids?: readonly string[] } = {},
) {
  const { costs, paid, net, owed } = balanceOf(tx, workspaceId, options.ids);
  const recorder = aliasedTable(principals, "settlement_recorder");
  // Without a person on the list, the member who answered is the person.
  const concerned = sql<string | null>`(case
    when ${expenseSettlements.paidBy} = 'NOT_PAID' then null
    when ${expenseSettlements.personId} is null then ${commands.tenantActorPrincipalId}
    else ${memberships.principalId}
  end)`;
  const partyName = sql<string | null>`(case
    when ${expenseSettlements.paidBy} = 'NOT_PAID' then coalesce(${parties.displayName}, ${expenseSettlements.payeeName})
    else coalesce(${persons.displayName}, ${recorder.displayName})
  end)`;
  const query = tx
    .select({
      id: expenseSettlements.id,
      branchId: expenseSettlements.branchId,
      currency: expenseSettlements.currency,
      paidBy: expenseSettlements.paidBy,
      personId: expenseSettlements.personId,
      partyId: expenseSettlements.partyId,
      cashGivenMinor: expenseSettlements.cashGivenMinor,
      postedMinor: costs.posted,
      waitingMinor: costs.waiting,
      paidMinor: net,
      owedMinor: owed,
      since: expenseSettlements.createdAt,
      sinceKey: sql<string>`to_char(${expenseSettlements.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      concernedPrincipalId: concerned,
      partyName: partyName.as("party_name"),
    })
    .from(expenseSettlements)
    .innerJoin(costs, eq(costs.settlementId, expenseSettlements.id))
    .leftJoin(paid, eq(paid.settlementId, expenseSettlements.id))
    .innerJoin(
      commands,
      and(
        eq(commands.workspaceId, expenseSettlements.workspaceId),
        eq(commands.id, expenseSettlements.createdByCommandId),
      ),
    )
    .leftJoin(recorder, eq(recorder.id, commands.tenantActorPrincipalId))
    .leftJoin(
      persons,
      and(eq(persons.workspaceId, expenseSettlements.workspaceId), eq(persons.id, expenseSettlements.personId)),
    )
    .leftJoin(
      memberships,
      and(eq(memberships.workspaceId, persons.workspaceId), eq(memberships.id, persons.membershipId)),
    )
    .leftJoin(
      parties,
      and(eq(parties.workspaceId, expenseSettlements.workspaceId), eq(parties.id, expenseSettlements.partyId)),
    );
  return {
    query,
    owed,
    concerned,
    partyName,
    scope: and(
      eq(expenseSettlements.workspaceId, workspaceId),
      ...(options.ids === undefined ? [] : [inArray(expenseSettlements.id, [...options.ids])]),
    ),
  };
}

type FactsRow = Awaited<ReturnType<typeof settlementFacts>["query"]>[number];

export function toFacts(row: FactsRow): SettlementFacts {
  return {
    id: row.id,
    branchId: row.branchId,
    currency: row.currency,
    paidBy: row.paidBy,
    cashGivenMinor: row.cashGivenMinor,
    postedMinor: row.postedMinor,
    waitingMinor: row.waitingMinor,
    paidMinor: row.paidMinor,
    owedMinor: row.owedMinor,
    since: row.since,
    concernedPrincipalId: row.concernedPrincipalId,
    party: partyOf(row),
  };
}

function partyOf(row: FactsRow): SettlementParty {
  if (row.partyName === null) return { kind: "NOT_NAMED" };
  if (row.paidBy !== "NOT_PAID") return { kind: "PERSON", personId: row.personId, name: row.partyName };
  return row.partyId === null
    ? { kind: "NAME", name: row.partyName }
    : { kind: "SUPPLIER", supplierId: row.partyId, name: row.partyName };
}

export async function loadSettlementFacts(
  tx: TenantTx,
  workspaceId: string,
  ids: readonly string[],
): Promise<Map<string, SettlementFacts>> {
  if (ids.length === 0) return new Map();
  const { query, scope } = settlementFacts(tx, workspaceId, { ids });
  const rows = await query.where(scope);
  return new Map(rows.map((row) => [row.id, toFacts(row)]));
}

/** The settlements a caller may pay or list: their branches, and a technician only what concerns them. */
export function readableSettlementSql(auth: AuthContext, concerned: SQL): SQL | undefined {
  return and(
    ...(auth.branchScope === "ALL" ? [] : [inArray(expenseSettlements.branchId, auth.branchScope)]),
    ...(auth.role === "TECHNICIAN" ? [sql`${concerned} = ${auth.principalId}`] : []),
  );
}

const holds = (roles: readonly string[], auth: AuthContext) => roles.includes(auth.role);

/** The fields the list, the expense and the repair share, for one caller. */
export function presentSettlement(auth: AuthContext, facts: SettlementFacts) {
  const kind = owedKind(facts.paidBy, facts.owedMinor);
  const isYou = facts.concernedPrincipalId === auth.principalId;
  const inScope = auth.branchScope === "ALL" || auth.branchScope.includes(facts.branchId);
  const paidOut = (facts.cashGivenMinor ?? 0n) + facts.paidMinor;
  return {
    settlementId: facts.id,
    paidBy: facts.paidBy,
    party: facts.party,
    branchId: facts.branchId,
    currency: facts.currency,
    cashGivenMinor: facts.cashGivenMinor === null ? null : serializeMinor(facts.cashGivenMinor),
    costMinor: serializeMinor(facts.postedMinor),
    waitingMinor: serializeMinor(facts.waitingMinor),
    paidMinor: serializeMinor(facts.paidMinor),
    paidOutMinor: serializeMinor(paidOut),
    settledCostMinor: serializeMinor(paidOut + facts.owedMinor),
    since: facts.since.toISOString(),
    isYou,
    canPay: kind !== null && !isYou && inScope && holds(PAYMENT_RECORDER_ROLES, auth),
    owed:
      kind === null
        ? null
        : { kind, amountMinor: serializeMinor(facts.owedMinor < 0n ? -facts.owedMinor : facts.owedMinor) },
  };
}

/** Each settlement with its payments, in the order of `ids`. The caller has checked these may be read. */
export async function settlementStates(
  tx: TenantTx,
  auth: AuthContext,
  ids: readonly string[],
): Promise<SettlementState[]> {
  if (ids.length === 0) return [];
  const facts = await loadSettlementFacts(tx, auth.workspaceId, ids);
  const rows = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.workspaceId, auth.workspaceId), inArray(payments.settlementId, [...ids])))
    .orderBy(asc(payments.createdAt), asc(payments.id));
  const commandIds = rows.map((row) => row.createdByCommandId);
  const actors = await commandActors(tx, auth.workspaceId, commandIds);
  const files = await commandArtifacts(tx, auth.workspaceId, commandIds);
  const cancelledBy = new Map(
    rows.flatMap((row) => (row.reversesPaymentId === null ? [] : [[row.reversesPaymentId, row.id] as const])),
  );
  return ids.flatMap((id): SettlementState[] => {
    const found = facts.get(id);
    if (found === undefined) return [];
    const shared = presentSettlement(auth, found);
    const inScope = auth.branchScope === "ALL" || auth.branchScope.includes(found.branchId);
    return [
      {
        ...shared,
        canCancelPayments: !shared.isYou && inScope && holds(PAYMENT_CANCELLER_ROLES, auth),
        payments: rows
          .filter((row) => row.settlementId === id)
          .map((row) => ({
            id: row.id,
            direction: row.direction,
            amountMinor: serializeMinor(row.amountMinor),
            method: row.method,
            reference: row.reference,
            paidOn: row.paidOn,
            countsOn: row.countsOn,
            note: row.note,
            recordedBy: actors.get(row.createdByCommandId)!,
            recordedAt: row.createdAt.toISOString(),
            reversesPaymentId: row.reversesPaymentId,
            reasonCode: row.reversalReasonCode,
            reasonText: row.reversalReasonText,
            cancelledByPaymentId: cancelledBy.get(row.id) ?? null,
            files: files.get(row.createdByCommandId) ?? [],
          })),
      },
    ];
  });
}
