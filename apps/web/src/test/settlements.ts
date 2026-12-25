import type { OwedDetailResponse, OwedItem, SettlementState } from "@routiq/contracts";

export const SETTLEMENT_ID = "77777777-7777-4777-8777-777777777777";
export const PAYMENT_ID = "88888888-8888-4888-8888-888888888888";
export const ENTRY_ID = "99999999-9999-4999-8999-999999999999";

/** Hervé paid 35 000 with their own money; nothing was given back yet. */
export function makeSettlement(over: Partial<SettlementState> = {}): SettlementState {
  return {
    settledCostMinor: over.costMinor ?? 35_000,
    paidOutMinor: (over.cashGivenMinor ?? 0) + (over.paidMinor ?? 0),
    settlementId: SETTLEMENT_ID,
    paidBy: "PERSON",
    party: { kind: "PERSON", personId: null, name: "Hervé" },
    branchId: "55555555-5555-4555-8555-555555555555",
    isYou: false,
    cashGivenMinor: null,
    currency: "XAF",
    costMinor: 35_000,
    waitingMinor: 0,
    paidMinor: 0,
    owed: { kind: "GIVE", amountMinor: 35_000 },
    since: "2026-12-20T08:00:00.000Z",
    canPay: true,
    payments: [],
    canCancelPayments: false,
    ...over,
  };
}

export function makeDetail(over: Partial<OwedDetailResponse> = {}): OwedDetailResponse {
  return {
    ...makeSettlement(over),
    asset: { id: "11111111-1111-4111-8111-111111111113", assetCode: "VH003" },
    workOrder: { id: "11111111-1111-4111-8111-111111111114", number: 7, description: "Freins avant" },
    entryId: ENTRY_ID,
    ...over,
  };
}

export function makeOwed(over: Partial<OwedItem> = {}): OwedItem {
  const { payments: _payments, canCancelPayments: _cancel, ...row } = makeDetail(over);
  return { ...row, owed: { kind: "GIVE", amountMinor: 35_000 }, ...over };
}
