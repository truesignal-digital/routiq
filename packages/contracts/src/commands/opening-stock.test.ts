import { describe, expect, it } from "vitest";
import { recordOpeningStockCommand, recordOpeningStockPayload } from "./opening-stock.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "opening-stock-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};

const opening = {
  movementId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  itemId: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
  branchCode: "DLA",
  quantity: 10,
  unitPriceMinor: 5_000,
  economicDate: "2026-12-15",
};

describe("recordOpeningStockPayload", () => {
  it("accepts an opening receipt, with or without a note, and trims the note", () => {
    expect(recordOpeningStockPayload.parse(opening)).toEqual(opening);
    expect(recordOpeningStockPayload.parse({ ...opening, note: "  Shelf B  " }).note).toBe("Shelf B");
    expect(
      recordOpeningStockCommand.safeParse({ name: "record-opening-stock", version: 1, envelope, payload: opening }).success,
    ).toBe(true);
  });

  it("takes a whole quantity above 0 and a unit price above 0", () => {
    expect(recordOpeningStockPayload.safeParse({ ...opening, quantity: 0 }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, quantity: 1.5 }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, quantity: -1 }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, unitPriceMinor: 0 }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, unitPriceMinor: 12.5 }).success).toBe(false);
  });

  it("refuses a total that is not a safe integer", () => {
    expect(
      recordOpeningStockPayload.safeParse({ ...opening, quantity: 1_000_000, unitPriceMinor: Number.MAX_SAFE_INTEGER })
        .success,
    ).toBe(false);
  });

  it("has no supplier, payment method or invoice entry, and no caller scope", () => {
    expect(recordOpeningStockPayload.safeParse({ ...opening, supplierName: "Garage Akwa" }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, paymentMethod: "CASH" }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, entryId: opening.itemId }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, branchId: opening.itemId }).success).toBe(false);
    expect(recordOpeningStockPayload.safeParse({ ...opening, note: "   " }).success).toBe(false);
  });
});
