import type { TODO_MONEY_CODES, TodoRow } from "@routiq/contracts";
import { and, asc, sql } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { expenseSettlements } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { settledRepairs, type SettledRepair } from "./owed.js";
import { serializeMinor } from "./serialize-minor.js";
import { owedKind, readableSettlementSql, settlementFacts, toFacts, type SettlementFacts } from "./settlements.js";
import { clip, daysSince, type Today } from "./todo-facts.js";

type PaymentCode = Extract<(typeof TODO_MONEY_CODES)[number], `MONEY_TO_${string}`>;

const CODES = { GIVE: "MONEY_TO_GIVE", TAKE_BACK: "MONEY_TO_TAKE_BACK", PAY: "MONEY_TO_PAY" } as const;

/** Each names a person to pay, so the oldest have their own row; the list holds the others. */
const NAMED_ROWS = 5;

const size = (facts: SettlementFacts) => (facts.owedMinor < 0n ? -facts.owedMinor : facts.owedMinor);

function repairWords(repair: SettledRepair | undefined) {
  return {
    ...(repair?.asset ? { assetCodes: [repair.asset.assetCode] } : {}),
    ...(repair?.workOrder ? { description: clip(repair.workOrder.description) } : {}),
  };
}

/**
 * Who to give money to, take cash back from or pay (ADR-0019), never shown to
 * the person concerned. The vehicle is only in the words, never in
 * `asset`: one row per vehicle must not hide a debt.
 */
export async function paymentRows(
  tx: TenantTx,
  auth: AuthContext,
  today: Today,
  asks: (code: PaymentCode) => boolean,
): Promise<TodoRow[]> {
  const { query, owed, concerned, scope } = settlementFacts(tx, auth.workspaceId);
  const rows = await query
    .where(
      and(
        scope,
        readableSettlementSql(auth, concerned),
        sql`${owed} <> 0`,
        sql`${concerned} is distinct from ${auth.principalId}`,
      ),
    )
    .orderBy(asc(expenseSettlements.createdAt), asc(expenseSettlements.id));

  const groups = new Map<string, { code: PaymentCode; waiting: SettlementFacts[] }>();
  for (const facts of rows.map(toFacts)) {
    const code = CODES[owedKind(facts.paidBy, facts.owedMinor)!];
    if (!asks(code)) continue;
    const key = `${code}:${facts.currency}`;
    const group = groups.get(key) ?? { code, waiting: [] };
    group.waiting.push(facts);
    groups.set(key, group);
  }

  const split = [...groups.values()].map(({ code, waiting }) => {
    const named = waiting.length <= NAMED_ROWS + 1 ? waiting : waiting.slice(0, NAMED_ROWS);
    return { code, named, others: waiting.slice(named.length) };
  });
  // Two repairs may owe one person the same amount: the vehicle and the repair tell them apart.
  const repairs = await settledRepairs(tx, auth.workspaceId, split.flatMap(({ named }) => named.map(({ id }) => id)));

  return split.flatMap(({ code, named, others }): TodoRow[] => {
    const shared = { code, severity: "INFO" as const, asset: null };
    return [
      ...named.map((facts) => ({
        ...shared,
        link: { kind: "expense_settlement" as const, id: facts.id, number: null },
        branchId: facts.branchId,
        since: facts.since.toISOString(),
        params: {
          ...(facts.party.kind === "NOT_NAMED" ? {} : { paidTo: facts.party.name }),
          amountMinor: serializeMinor(size(facts)),
          currency: facts.currency,
          days: daysSince(facts.since, today),
          ...repairWords(repairs.get(facts.id)),
        },
      })),
      ...(others.length === 0
        ? []
        : [
            {
              ...shared,
              link: { kind: "owed" as const, id: null, number: null },
              branchId: null,
              since: others[0]!.since.toISOString(),
              params: {
                count: others.length,
                amountMinor: serializeMinor(others.reduce((sum, facts) => sum + size(facts), 0n)),
                currency: others[0]!.currency,
                days: daysSince(others[0]!.since, today),
              },
            },
          ]),
    ];
  });
}
