import type { HistoryParams, HistoryPayer } from "@routiq/contracts";
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { expenseSettlements, financialEntries, payments } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { serializeMinor } from "./serialize-minor.js";
import { loadSettlementFacts, type SettlementFacts } from "./settlements.js";

/**
 * What a history says about who paid (ADR-0019). The caller has already been
 * let in to the expenses these payments are for.
 */

const partyName = ({ party }: SettlementFacts): string | null => (party.kind === "NOT_NAMED" ? null : party.name);

/** Who put in the money of each expense, by entry id; none for one that names nobody. */
export async function payersOfEntries(
  tx: TenantTx,
  workspaceId: string,
  entryIds: readonly string[],
): Promise<Map<string, HistoryParams>> {
  if (entryIds.length === 0) return new Map();
  const entries = await tx
    .select({ id: financialEntries.id, settlementId: financialEntries.settlementId })
    .from(financialEntries)
    .where(and(eq(financialEntries.workspaceId, workspaceId), inArray(financialEntries.id, [...entryIds])));
  const facts = await loadSettlementFacts(tx, workspaceId, settlementIds(entries));
  return new Map(
    entries.flatMap(({ id, settlementId }) => {
      const found = settlementId === null ? undefined : facts.get(settlementId);
      return found === undefined ? [] : [[id, { paidBy: found.paidBy, payerName: partyName(found) }] as const];
    }),
  );
}

const settlementIds = (rows: ReadonlyArray<{ settlementId: string | null }>): string[] => [
  ...new Set(rows.flatMap((row) => (row.settlementId === null ? [] : [row.settlementId]))),
];

export function payerOf(facts: SettlementFacts): HistoryPayer {
  return {
    paidBy: facts.paidBy,
    name: facts.paidBy === "CASH_DESK" ? null : partyName(facts),
    settled: facts.postedMinor > 0n && facts.owedMinor === 0n,
  };
}

/**
 * Each payment's own facts, by payment id. What is left is counted as it stood
 * right after that payment, by the rule of `balanceOf` (`settlements.ts`), so a
 * first part payment does not claim the debt a second one settled.
 */
export async function paymentParams(
  tx: TenantTx,
  workspaceId: string,
  paymentIds: readonly string[],
): Promise<Map<string, HistoryParams>> {
  if (paymentIds.length === 0) return new Map();
  const until = alias(payments, "payments_until");
  const net = sql`(
    select sum(case ${until.direction} when 'OUT' then ${until.amountMinor} else -${until.amountMinor} end)
    from ${payments} ${sql.identifier("payments_until")}
    where ${until.workspaceId} = ${payments.workspaceId}
      and ${until.settlementId} = ${payments.settlementId}
      and (${until.createdAt}, ${until.id}) <= (${payments.createdAt}, ${payments.id})
  )`;
  const costs = (which: ReturnType<typeof sql>) => sql`(
    select coalesce(sum(${financialEntries.amountMinor}), 0) from ${financialEntries}
    where ${financialEntries.workspaceId} = ${payments.workspaceId}
      and ${financialEntries.settlementId} = ${payments.settlementId}
      and ${which}
  )`;
  const posted = costs(
    sql`${financialEntries.status} in ('POSTED', 'REVERSED') and ${financialEntries.postedAt} <= ${payments.createdAt}`,
  );
  const declared = costs(
    sql`${financialEntries.reversesEntryId} is null and ${financialEntries.createdAt} <= ${payments.createdAt}`,
  );
  const given = expenseSettlements.cashGivenMinor;
  const rows = await tx
    .select({
      id: payments.id,
      settlementId: payments.settlementId,
      direction: payments.direction,
      left: sql<string>`(case
        when ${expenseSettlements.paidBy} <> 'CASH_DESK' then ${posted} - ${net}
        else greatest(${posted} - ${given}, 0) - greatest(${given} - ${declared}, 0) - ${net}
      end)::bigint::text`,
    })
    .from(payments)
    .innerJoin(
      expenseSettlements,
      and(
        eq(expenseSettlements.workspaceId, payments.workspaceId),
        eq(expenseSettlements.id, payments.settlementId),
      ),
    )
    .where(and(eq(payments.workspaceId, workspaceId), inArray(payments.id, [...paymentIds])));
  const facts = await loadSettlementFacts(tx, workspaceId, settlementIds(rows));
  return new Map(
    rows.map((row) => {
      const settlement = facts.get(row.settlementId);
      const left = BigInt(row.left);
      return [
        row.id,
        {
          paymentDirection: row.direction,
          paidBy: settlement?.paidBy ?? null,
          partyName: settlement === undefined ? null : partyName(settlement),
          leftMinor: serializeMinor(left < 0n ? -left : left),
        },
      ];
    }),
  );
}
