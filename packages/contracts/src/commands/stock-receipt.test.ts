import { describe, expect, it } from "vitest";
import {
  receiptTotalMinor,
  receiveStockCommand,
  receiveStockCommandV2,
  receiveStockPayload,
  receiveStockPayloadV2,
  reverseStockReceiptCommand,
  reverseStockReceiptPayload,
} from "./stock-receipt.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "stock-receipt-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};

const receipt = {
  movementId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  entryId: "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
  itemId: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
  branchCode: "DLA",
  quantity: 10,
  unitPriceMinor: 5_000,
  economicDate: "2026-12-14",
  supplierName: "  Garage Akwa ",
  paymentMethod: "CASH",
};

const reversal = {
  receiptMovementId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  reversalMovementId: "6ba7b813-9dad-11d1-80b4-00c04fd430c8",
  reversalEntryId: "6ba7b814-9dad-11d1-80b4-00c04fd430c8",
  reasonCode: "ENTERED_TWICE",
};

describe("receiveStockPayload", () => {
  it("accepts a receipt and trims the supplier", () => {
    const parsed = receiveStockPayload.parse(receipt);
    expect(parsed.supplierName).toBe("Garage Akwa");
    expect(receiptTotalMinor(parsed)).toBe(50_000);
    expect(receiveStockCommand.safeParse({ name: "receive-stock", version: 1, envelope, payload: receipt }).success).toBe(true);
  });

  it("accepts the optional warranty, the same fields as a vehicle's", () => {
    const parsed = receiveStockPayload.parse({
      ...receipt,
      warrantyStartDate: "2026-12-14",
      warrantyEndDate: "2027-12-14",
      warrantyKmLimit: 20_000,
    });
    expect(parsed.warrantyEndDate).toBe("2027-12-14");
    expect(receiveStockPayload.safeParse({ ...receipt, warrantyEndDate: "2027-06-30" }).success).toBe(true);
  });

  it("refuses a warranty that ends before it starts, and a km limit that is not positive", () => {
    expect(
      receiveStockPayload.safeParse({ ...receipt, warrantyStartDate: "2027-01-02", warrantyEndDate: "2027-01-01" }).success,
    ).toBe(false);
    expect(receiveStockPayload.safeParse({ ...receipt, warrantyKmLimit: 0 }).success).toBe(false);
  });

  it("refuses a unit price of 0: a free part enters by a count", () => {
    expect(receiveStockPayload.safeParse({ ...receipt, unitPriceMinor: 0 }).success).toBe(false);
    expect(receiveStockPayload.safeParse({ ...receipt, unitPriceMinor: -5 }).success).toBe(false);
  });

  it("takes whole quantities only", () => {
    expect(receiveStockPayload.safeParse({ ...receipt, quantity: 1.5 }).success).toBe(false);
    expect(receiveStockPayload.safeParse({ ...receipt, quantity: 0 }).success).toBe(false);
    expect(receiveStockPayload.safeParse({ ...receipt, quantity: 1_000_001 }).success).toBe(false);
  });

  it("refuses a total beyond a safe integer", () => {
    expect(
      receiveStockPayload.safeParse({ ...receipt, quantity: 1_000_000, unitPriceMinor: Number.MAX_SAFE_INTEGER }).success,
    ).toBe(false);
  });

  it("requires a supplier and a known payment method, and names no unknown field", () => {
    expect(receiveStockPayload.safeParse({ ...receipt, supplierName: "  " }).success).toBe(false);
    expect(receiveStockPayload.safeParse({ ...receipt, paymentMethod: "CHEQUE" }).success).toBe(false);
    expect(receiveStockPayload.safeParse({ ...receipt, branchId: receipt.itemId }).success).toBe(false);
  });
});

describe("receiveStockPayloadV2 (#754)", () => {
  const { supplierName: _supplierName, ...facts } = receipt;
  const picked = { ...facts, supplierId: "6ba7b815-9dad-11d1-80b4-00c04fd430c8" };

  it("takes a supplier from the list in place of a typed name", () => {
    expect(receiveStockPayloadV2.parse(picked).supplierId).toBe(picked.supplierId);
    expect(receiveStockCommandV2.safeParse({ name: "receive-stock", version: 2, envelope, payload: picked }).success).toBe(true);
    expect(receiveStockPayloadV2.safeParse(facts).success).toBe(false);
    expect(receiveStockPayloadV2.safeParse({ ...picked, supplierId: "Garage Akwa" }).success).toBe(false);
    expect(receiveStockPayloadV2.safeParse({ ...picked, supplierName: "Garage Akwa" }).success).toBe(false);
  });

  it("leaves v1 without a supplier id", () => {
    expect(receiveStockPayload.safeParse({ ...receipt, supplierId: picked.supplierId }).success).toBe(false);
  });

  it("keeps v1's rules on the total and the warranty", () => {
    expect(
      receiveStockPayloadV2.safeParse({ ...picked, quantity: 1_000_000, unitPriceMinor: Number.MAX_SAFE_INTEGER }).success,
    ).toBe(false);
    expect(
      receiveStockPayloadV2.safeParse({ ...picked, warrantyStartDate: "2027-01-02", warrantyEndDate: "2027-01-01" }).success,
    ).toBe(false);
  });
});

describe("reverseStockReceiptPayload", () => {
  it("accepts a reason from reverse-entry's list", () => {
    expect(reverseStockReceiptPayload.safeParse(reversal).success).toBe(true);
    expect(
      reverseStockReceiptCommand.safeParse({ name: "reverse-stock-receipt", version: 1, envelope, payload: reversal }).success,
    ).toBe(true);
  });

  it("requires the text for OTHER", () => {
    expect(reverseStockReceiptPayload.safeParse({ ...reversal, reasonCode: "OTHER" }).success).toBe(false);
    expect(reverseStockReceiptPayload.safeParse({ ...reversal, reasonCode: "OTHER", reasonText: "Wrong part" }).success).toBe(
      true,
    );
    expect(reverseStockReceiptPayload.safeParse({ ...reversal, reasonCode: "MISTAKE" }).success).toBe(false);
  });
});
