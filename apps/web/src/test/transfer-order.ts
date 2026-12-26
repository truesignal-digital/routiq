import type { TransferOrderDetail } from "@routiq/contracts";

const actor = { principalId: "22222222-2222-4222-8222-222222222222", displayName: "Hervé Nkoulou", scope: "WORKSPACE" as const };

/** One waiting transfer of 10 filters and 4 tyres from Douala to Yaoundé, asked for by Hervé. */
export function transferOrder(over: Partial<TransferOrderDetail> = {}): TransferOrderDetail {
  const line = { confirmedQuantity: 0, settledQuantity: 0, inTransitQuantity: 0, dispatchedQuantity: null, carriedValueMinor: null };
  return {
    id: "55555555-5555-4555-8555-555555555555",
    transferNumber: 4,
    status: "WAITING_APPROVAL",
    source: {
      branch: { id: "77777777-7777-4777-8777-777777777777", code: "DLA", name: "Douala" },
      store: { id: "88888888-8888-4888-8888-888888888888", name: "Magasin de Douala" },
    },
    destination: {
      branch: { id: "77777777-7777-4777-8777-777777777778", code: "YDE", name: "Yaoundé" },
      store: { id: "88888888-8888-4888-8888-888888888889", name: "Magasin de Yaoundé" },
    },
    requester: actor,
    createdAt: "2026-12-22T06:00:00.000Z",
    lineCount: 2,
    requestedUnits: 14,
    inTransitUnits: 0,
    dispatchedUnits: null,
    rowVersion: 2,
    lines: [
      {
        ...line,
        lineKey: "66666666-6666-4666-8666-666666666661",
        lineNo: 1,
        item: { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" },
        requestedQuantity: 10,
        sourceOnHand: 25,
        sourceAvailable: 25,
      },
      {
        ...line,
        lineKey: "66666666-6666-4666-8666-666666666662",
        lineNo: 2,
        item: { id: "11111111-1111-4111-8111-111111111112", name: "Pneu 315/80", unit: "PIECE" },
        requestedQuantity: 4,
        sourceOnHand: 6,
        sourceAvailable: 6,
      },
    ],
    decision: null,
    cancellation: null,
    dispatch: null,
    confirmations: [],
    settlements: [],
    ...over,
  };
}

/** The same transfer on the road: Awa dispatched all of it, 3 filters and 4 tyres have not arrived. */
export function transferInTransit(over: Partial<TransferOrderDetail> = {}): TransferOrderDetail {
  const order = transferOrder();
  const [filters, tyres] = order.lines;
  const awa = { principalId: "22222222-2222-4222-8222-222222222223", displayName: "Awa Ngono", scope: "WORKSPACE" as const };
  return {
    ...order,
    status: "IN_TRANSIT",
    inTransitUnits: 7,
    dispatchedUnits: 14,
    lines: [
      { ...filters!, sourceAvailable: null, dispatchedQuantity: 10, confirmedQuantity: 7, inTransitQuantity: 3 },
      { ...tyres!, sourceAvailable: null, dispatchedQuantity: 4, inTransitQuantity: 4 },
    ],
    dispatch: {
      by: awa,
      at: "2026-12-22T08:00:00.000Z",
      economicDate: "2026-12-22",
      lines: order.lines.map(({ lineKey, item, requestedQuantity }) => ({
        lineKey,
        item,
        quantity: requestedQuantity,
        excessQuantity: 0,
      })),
    },
    ...over,
  };
}
