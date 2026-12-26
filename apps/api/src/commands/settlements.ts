import type {
  CommandEnvelope,
  CommandWarningCode,
  ExpenseSettlementInput,
} from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { expenseSettlements, financialEntries, memberships, persons } from "../db/schema.js";
import { loadSettlementFacts, toGiveFor, type SettlementFacts } from "../reads/settlements.js";
import { appendAuditEvent, CommandError, type CommandContext, type Tx } from "./dispatcher.js";
import { requireActiveSupplier } from "./suppliers.js";

/** Advisory-lock class for one settlement; 8241 and 8242 are members and branches. */
const SETTLEMENT_LOCK_CLASS = 8243;

/**
 * Everything that changes what a settlement owes holds this until it commits:
 * paying, cancelling a payment, approving, refusing, editing or cancelling its
 * expenses. Always taken before any entry's row lock, so no two of them can
 * wait on each other. An advisory lock because the runtime role may not lock a
 * row it cannot update, and a settlement is never updated.
 */
export async function lockSettlement(tx: Tx, settlementId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${SETTLEMENT_LOCK_CLASS}, hashtext(${settlementId}))`);
}

/** `lockSettlement` for the one this entry names, if any. Reads it unlocked: it never changes after insert. */
export async function lockEntrySettlement(tx: Tx, ctx: CommandContext, entryId: string): Promise<string | null> {
  const [entry] = await tx
    .select({ settlementId: financialEntries.settlementId })
    .from(financialEntries)
    .where(and(eq(financialEntries.workspaceId, ctx.workspaceId), eq(financialEntries.id, entryId)));
  const settlementId = entry?.settlementId ?? null;
  if (settlementId !== null) await lockSettlement(tx, settlementId);
  return settlementId;
}

/** What the answer says on each cost entry it covers. */
export interface EntrySettlement {
  settlementId: string;
  paymentMethod: "CASH" | "ON_ACCOUNT";
  partyId?: string;
  counterpartyName?: string;
}

/** Writes the answer to "who paid?", before the entries that name it. */
export async function recordSettlement(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  answer: ExpenseSettlementInput,
  target: {
    branchId: string;
    currency: string;
    /** Who was paid, when the money already left. The settlement holds only a payee who waits, so this goes on the entries. */
    payee?: { supplierId?: string | undefined; counterpartyName?: string | undefined } | undefined;
  },
): Promise<{ entry: EntrySettlement; warnings: CommandWarningCode[] }> {
  const settlementId = crypto.randomUUID();
  const personId = await answeredPerson(tx, ctx, answer);
  const supplierId = answer.paidBy === "NOT_PAID" ? answer.supplierId : target.payee?.supplierId;
  const supplier = supplierId === undefined ? undefined : await requireActiveSupplier(tx, ctx, supplierId);
  const owedPartyId = answer.paidBy === "NOT_PAID" ? (supplier?.id ?? null) : null;
  const payeeName = answer.paidBy === "NOT_PAID" ? answer.payeeName : undefined;
  const cashGivenMinor = answer.paidBy === "CASH_DESK" ? answer.cashGivenMinor : undefined;
  const createdAt = new Date();

  await tx.insert(expenseSettlements).values({
    id: settlementId,
    workspaceId: ctx.workspaceId,
    branchId: target.branchId,
    currency: target.currency,
    paidBy: answer.paidBy,
    personId,
    partyId: owedPartyId,
    payeeName: payeeName ?? null,
    cashGivenMinor: cashGivenMinor === undefined ? null : BigInt(cashGivenMinor),
    createdByCommandId: envelope.commandId,
    createdAt,
  });
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "expense_settlement.recorded",
    entityType: "expense_settlement",
    entityId: settlementId,
    afterState: {
      id: settlementId,
      workspaceId: ctx.workspaceId,
      branchId: target.branchId,
      currency: target.currency,
      paidBy: answer.paidBy,
      personId,
      partyId: owedPartyId,
      payeeName: payeeName ?? null,
      cashGivenMinor: cashGivenMinor ?? null,
      createdByCommandId: envelope.commandId,
      createdAt: createdAt.toISOString(),
    },
    changedFields: [
      "id",
      "workspaceId",
      "branchId",
      "currency",
      "paidBy",
      "personId",
      "partyId",
      "payeeName",
      "cashGivenMinor",
      "createdByCommandId",
      "createdAt",
    ],
  });

  const payee = supplier?.displayName ?? payeeName ?? target.payee?.counterpartyName;
  return {
    entry: {
      settlementId,
      paymentMethod: answer.paidBy === "CASH_DESK" ? "CASH" : "ON_ACCOUNT",
      ...(supplier === undefined ? {} : { partyId: supplier.id }),
      ...(payee === undefined ? {} : { counterpartyName: payee }),
    },
    warnings: answer.paidBy === "NOT_PAID" && payee === undefined ? ["PAYEE_NOT_NAMED"] : [],
  };
}

/**
 * The person who paid or was given the cash: the one named, else the caller's
 * own. Null when the caller has none on the list; the command's receipt then
 * says who it was, so nobody is made to pick themselves.
 */
async function answeredPerson(
  tx: Tx,
  ctx: CommandContext,
  answer: ExpenseSettlementInput,
): Promise<string | null> {
  if (answer.paidBy === "NOT_PAID") return null;
  if (answer.paidBy === "PERSON" && answer.personId !== undefined) {
    const [person] = await tx
      .select({ id: persons.id })
      .from(persons)
      .where(
        and(eq(persons.workspaceId, ctx.workspaceId), eq(persons.id, answer.personId), eq(persons.active, true)),
      );
    if (!person) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "person",
        missing: [answer.personId],
      });
    }
    return person.id;
  }
  const [own] = await tx
    .select({ id: persons.id })
    .from(persons)
    .innerJoin(
      memberships,
      and(eq(memberships.workspaceId, persons.workspaceId), eq(memberships.id, persons.membershipId)),
    )
    .where(and(eq(persons.workspaceId, ctx.workspaceId), eq(memberships.principalId, ctx.principalId)));
  return own?.id ?? null;
}

/** The locked settlement with what it owes now. Call after `lockSettlement`. */
export async function requireSettlement(
  tx: Tx,
  ctx: CommandContext,
  settlementId: string,
): Promise<SettlementFacts> {
  const facts = (await loadSettlementFacts(tx, ctx.workspaceId, [settlementId])).get(settlementId);
  if (!facts) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", {
      referenceType: "settlement",
      referenceId: settlementId,
    });
  }
  return facts;
}

/**
 * Cancelling an expense may not leave more paid than owed: the payments made
 * on it are cancelled first. Money taken back never stands in the way.
 */
export async function assertCancellationLeavesNothingOverpaid(
  tx: Tx,
  ctx: CommandContext,
  settlementId: string,
  cancelledMinor: bigint,
): Promise<void> {
  const facts = await requireSettlement(tx, ctx, settlementId);
  const owedAfter = toGiveFor(facts, facts.postedMinor - cancelledMinor);
  if (facts.paidMinor > 0n && facts.paidMinor > owedAfter) {
    throw new CommandError(409, "ENTRY_HAS_PAYMENTS", {
      paidMinor: Number(facts.paidMinor),
      owedAfterMinor: Number(owedAfter),
    });
  }
}
