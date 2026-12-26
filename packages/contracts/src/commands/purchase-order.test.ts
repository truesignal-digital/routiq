import { describe, expect, it } from "vitest";
import {
  cancelPurchaseOrderPayload,
  PURCHASE_ORDER_LINES_MAX,
  purchaseOrderTotal,
  rejectPurchaseOrderPayload,
  submitPurchaseOrderCommand,
  submitPurchaseOrderPayload,
} from "./purchase-order.js";

const uuid = (n: number) => `6ba7b810-9dad-11d1-80b4-${String(n).padStart(12, "0")}`;
const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "purchase-order-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};
const line = (n: number, extra: Record<string, unknown> = {}) => ({
  lineKey: uuid(100 + n),
  itemId: uuid(200 + n),
  quantity: 8,
  unitPriceMinor: 150_000,
  ...extra,
});
const order = { orderId: uuid(1), revisionId: uuid(2), branchCode: "DLA", supplierId: uuid(3), lines: [line(1), line(2)] };

describe("submitPurchaseOrderPayload", () => {
  it("accepts an order, the same part twice at two prices, and a free line", () => {
    expect(submitPurchaseOrderCommand.safeParse({ name: "submit-purchase-order", version: 1, envelope, payload: order }).success).toBe(true);
    const lines = [line(1), line(2, { itemId: line(1).itemId, unitPriceMinor: 0 })];
    expect(submitPurchaseOrderPayload.safeParse({ ...order, lines }).success).toBe(true);
  });

  it("refuses no line, too many, and one line key used twice", () => {
    const many = Array.from({ length: PURCHASE_ORDER_LINES_MAX + 1 }, (_, n) => line(n));
    expect(submitPurchaseOrderPayload.safeParse({ ...order, lines: many.slice(1) }).success).toBe(true);
    for (const lines of [[], many, [line(1), line(1)]]) {
      expect(submitPurchaseOrderPayload.safeParse({ ...order, lines }).success).toBe(false);
    }
  });

  it("refuses quantities and prices that are no count or no whole franc, and a total no number holds", () => {
    for (const extra of [
      { quantity: 0 },
      { quantity: 1.5 },
      { unitPriceMinor: -1 },
      { unitPriceMinor: 0.5 },
      { unitPriceMinor: Number.MAX_SAFE_INTEGER },
    ]) {
      expect(submitPurchaseOrderPayload.safeParse({ ...order, lines: [line(1, extra)] }).success).toBe(false);
    }
    expect(purchaseOrderTotal(order.lines)).toBe(2_400_000n);
  });

  it("takes no tenant, person or status from the client", () => {
    for (const extra of [{ workspaceId: uuid(9) }, { requesterPrincipalId: uuid(9) }, { status: "APPROVED" }]) {
      expect(submitPurchaseOrderPayload.safeParse({ ...order, ...extra }).success).toBe(false);
    }
  });
});

describe("a refusal or a cancellation", () => {
  it("needs a reason", () => {
    for (const reason of [undefined, "", "   "]) {
      expect(rejectPurchaseOrderPayload.safeParse({ orderId: uuid(1), revisionId: uuid(2), reason }).success).toBe(false);
      expect(cancelPurchaseOrderPayload.safeParse({ orderId: uuid(1), reason }).success).toBe(false);
    }
  });
});
