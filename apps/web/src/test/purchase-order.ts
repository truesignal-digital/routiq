import type { PurchaseOrderDetail } from "@routiq/contracts";

const actor = { principalId: "22222222-2222-4222-8222-222222222222", displayName: "Hervé Nkoulou", scope: "WORKSPACE" as const };

/** One waiting order for 10 filters at 5 000 each, asked for by Hervé. */
export function purchaseOrder(over: Partial<PurchaseOrderDetail> = {}): PurchaseOrderDetail {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    orderNumber: 4,
    status: "WAITING_APPROVAL",
    delivery: null,
    supplier: { id: "44444444-4444-4444-8444-444444444444", name: "Garage Akwa" },
    branch: { id: "77777777-7777-4777-8777-777777777777", code: "DLA", name: "Douala" },
    store: { id: "88888888-8888-4888-8888-888888888888", name: "Magasin principal" },
    requester: actor,
    createdAt: "2026-12-22T06:00:00.000Z",
    revisionId: "99999999-9999-4999-8999-999999999999",
    revisionNo: 1,
    submittedBy: actor,
    submittedAt: "2026-12-22T06:00:00.000Z",
    lineCount: 1,
    totalMinor: 50_000,
    currency: "XAF",
    rowVersion: 2,
    lines: [
      {
        lineKey: "66666666-6666-4666-8666-666666666666",
        lineNo: 1,
        item: { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" },
        quantity: 10,
        unitPriceMinor: 5000,
        totalMinor: 50_000,
        receivedQuantity: 0,
      },
    ],
    revisions: [],
    deliveries: [],
    cancellation: null,
    ...over,
  };
}
