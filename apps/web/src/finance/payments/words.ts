import type { TFunction } from "i18next";
import type { OwedKind, SettlementParty } from "@routiq/contracts";
import type { CommandIntentRef } from "@/commands/labels.js";

/** record-payment under its three names: hand over, take back, pay a garage. */
export const PAYMENT_INTENT = {
  GIVE: { command: "record-payment", intent: "give" },
  TAKE_BACK: { command: "record-payment", intent: "takeBack" },
  PAY: { command: "record-payment", intent: "pay" },
} as const satisfies Record<OwedKind, CommandIntentRef>;

export function partyName(party: SettlementParty): string | undefined {
  return party.kind === "NOT_NAMED" ? undefined : party.name;
}

/** "Give 35 000 FCFA to Hervé": what is left to do, in one line. */
export function owedSentence(t: TFunction, kind: OwedKind, party: SettlementParty, amount: string): string {
  const name = partyName(party);
  return t(`finance.owed.sentence.${kind}`, { amount, named: name === undefined ? "no" : "yes", name: name ?? "" });
}

/** The same, as the words of a button: "Give 35 000 FCFA". */
export function payAction(t: TFunction, kind: OwedKind, amount: string): string {
  return t(`finance.owed.action.${kind}`, { amount });
}
