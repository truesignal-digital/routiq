import type { ExpenseSettlementInput, SettlementPaidBy } from "@routiq/contracts";
import { parseMoneyXaf } from "@/lib/format.js";
import type { PickedSupplier } from "@/suppliers/SupplierPicker.js";

/** The answer to "Who paid?" while it is being given (ADR-0019, docs/specs/payments.md). */
export interface WhoPaidDraft {
  answer?: SettlementPaidBy | undefined;
  /** The cash handed over, as typed; undefined follows the repair's cost. */
  cashInput?: string | undefined;
  /** Whose own money it was; undefined is the person answering. */
  personId?: string | undefined;
  /** The garage or shop still owed; none is accepted, and Money says so. */
  supplier?: PickedSupplier | undefined;
}

export function cashGiven(draft: WhoPaidDraft, costMinor: number): number | null {
  return draft.cashInput === undefined ? costMinor : parseMoneyXaf(draft.cashInput);
}

/** The payload's `settlement`, or null while the answer is missing or incomplete. */
export function toSettlement(draft: WhoPaidDraft, costMinor: number): ExpenseSettlementInput | null {
  switch (draft.answer) {
    case undefined:
      return null;
    case "CASH_DESK": {
      const cashGivenMinor = cashGiven(draft, costMinor);
      return cashGivenMinor === null || cashGivenMinor <= 0 ? null : { paidBy: "CASH_DESK", cashGivenMinor };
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
  const given = cashGiven(draft, costMinor);
  if (given === null || given <= 0 || costMinor <= 0) return null;
  if (given === costMinor) return { kind: "EVEN" };
  return given > costMinor
    ? { kind: "GIVE_BACK", amountMinor: given - costMinor }
    : { kind: "OWED_TO_YOU", amountMinor: costMinor - given };
}
