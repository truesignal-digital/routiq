import type { ExpenseSettlementInput, SettlementPaidBy } from "@routiq/contracts";
import { parseMoneyXaf } from "@/lib/format.js";
import type { PickedSupplier } from "@/suppliers/SupplierPicker.js";

/** The answer to "Who paid?" while it is being given (ADR-0019, docs/specs/payments.md). */
export interface WhoPaidDraft {
  answer?: SettlementPaidBy | undefined;
  /** The cash handed over, as typed. Never filled in for the person: it is what they count. */
  cashInput?: string | undefined;
  /** Whose own money it was; undefined is the person answering. */
  personId?: string | undefined;
  /** The garage or shop, still owed or already paid; none is accepted, and Money says so. */
  supplier?: PickedSupplier | undefined;
}

export function cashGiven(draft: WhoPaidDraft): number | null {
  const given = parseMoneyXaf(draft.cashInput ?? "");
  return given !== null && given > 0 ? given : null;
}

/** The payload's `settlement`, or null while the answer is missing or incomplete. */
export function toSettlement(draft: WhoPaidDraft): ExpenseSettlementInput | null {
  switch (draft.answer) {
    case undefined:
      return null;
    case "CASH_DESK": {
      const cashGivenMinor = cashGiven(draft);
      return cashGivenMinor === null ? null : { paidBy: "CASH_DESK", cashGivenMinor };
    }
    case "PERSON":
      return { paidBy: "PERSON", ...(draft.personId === undefined ? {} : { personId: draft.personId }) };
    case "NOT_PAID":
      return { paidBy: "NOT_PAID", ...(draft.supplier === undefined ? {} : { supplierId: draft.supplier.id }) };
  }
}

export type CashBalance = { kind: "GIVE_BACK" | "OWED_TO_YOU"; amountMinor: number } | { kind: "EVEN" };

/** What the cash handed over leaves between the desk and the person; null until both amounts are known. */
export function cashBalance(draft: WhoPaidDraft, costMinor: number): CashBalance | null {
  const given = cashGiven(draft);
  if (given === null || costMinor <= 0) return null;
  if (given === costMinor) return { kind: "EVEN" };
  return given > costMinor
    ? { kind: "GIVE_BACK", amountMinor: given - costMinor }
    : { kind: "OWED_TO_YOU", amountMinor: costMinor - given };
}

/**
 * What the answer leaves between the cash desk and the person answering, once
 * it is saved; null when it is even or concerns somebody else.
 */
export function leftWithYou(draft: WhoPaidDraft, costMinor: number): { kind: "GIVE" | "TAKE_BACK"; amountMinor: number } | null {
  if (draft.answer === "PERSON") {
    return draft.personId === undefined && costMinor > 0 ? { kind: "GIVE", amountMinor: costMinor } : null;
  }
  if (draft.answer !== "CASH_DESK") return null;
  const balance = cashBalance(draft, costMinor);
  return balance === null || balance.kind === "EVEN"
    ? null
    : { kind: balance.kind === "GIVE_BACK" ? "TAKE_BACK" : "GIVE", amountMinor: balance.amountMinor };
}
