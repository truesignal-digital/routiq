import { describe, expect, it } from "vitest";
import { receivePurchaseOrderPayload } from "./purchase-receipt.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const line = { lineKey: id(4), movementId: id(5), quantity: 4 };
const delivery = {
  orderId: id(1),
  receiptId: id(2),
  entryId: id(3),
  economicDate: "2026-12-22",
  lines: [line],
  refusals: [],
};
const accepts = (payload: unknown) => receivePurchaseOrderPayload.safeParse(payload).success;

describe("receive-purchase-order.v1", () => {
  it("takes what went into the store and what stayed with the supplier", () => {
    expect(accepts(delivery)).toBe(true);
    expect(
      accepts({
        ...delivery,
        deliveryNoteNumber: "BL-881",
        refusals: [
          { lineKey: id(4), quantity: 1, reason: "DAMAGED" },
          { itemId: id(6), quantity: 2, reason: "WRONG_ITEM" },
        ],
      }),
    ).toBe(true);
  });

  it("keeps a delivery nothing was accepted from, but not an empty one", () => {
    expect(accepts({ ...delivery, lines: [], refusals: [{ lineKey: id(4), quantity: 8, reason: "DAMAGED" }] })).toBe(true);
    expect(accepts({ ...delivery, lines: [] })).toBe(false);
  });

  it("names a line once, under a movement of its own", () => {
    expect(accepts({ ...delivery, lines: [line, { ...line, movementId: id(7) }] })).toBe(false);
    expect(accepts({ ...delivery, lines: [line, { ...line, lineKey: id(7) }] })).toBe(false);
  });

  it("ties a refusal to an order line or to an item, never both and never neither", () => {
    const refused = (refusal: object) => accepts({ ...delivery, refusals: [{ quantity: 1, reason: "DAMAGED", ...refusal }] });
    expect(refused({ lineKey: id(4) })).toBe(true);
    expect(refused({ lineKey: id(4), itemId: id(6) })).toBe(false);
    expect(refused({})).toBe(false);
  });

  it("takes no price: the approved one applies", () => {
    expect(accepts({ ...delivery, lines: [{ ...line, unitPriceMinor: 150_000 }] })).toBe(false);
  });
});
