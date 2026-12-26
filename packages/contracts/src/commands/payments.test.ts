import { describe, expect, it } from "vitest";
import { recordPaymentCommand, reversePaymentCommand } from "./payments.js";

const id = "6b1f7a52-0d7e-4c9c-9a53-0c1c2f6a1b01";
const other = "6b1f7a52-0d7e-4c9c-9a53-0c1c2f6a1b02";
const envelope = {
  commandId: id,
  idempotencyKey: "device1-payment-0001",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};

function pay(change: Record<string, unknown>) {
  return recordPaymentCommand.safeParse({
    name: "record-payment",
    version: 1,
    envelope,
    payload: {
      paymentId: id,
      settlementId: other,
      direction: "OUT",
      amountMinor: 35_000,
      method: "CASH",
      paidOn: "2026-09-20",
      ...change,
    },
  });
}

function cancel(change: Record<string, unknown>) {
  return reversePaymentCommand.safeParse({
    name: "reverse-payment",
    version: 1,
    envelope,
    payload: { reversalPaymentId: id, originalPaymentId: other, ...change },
  });
}

describe("record-payment contract", () => {
  it("takes a payment in francs, in either direction", () => {
    expect(pay({}).data?.payload.currency).toBe("XAF");
    expect(pay({ direction: "IN" }).success).toBe(true);
  });

  it.each([0, -1, 1.5])("refuses the amount %s", (amountMinor) => {
    expect(pay({ amountMinor }).success).toBe(false);
  });

  it("refuses a method that is not a way of paying", () => {
    expect(pay({ method: "ON_ACCOUNT" }).success).toBe(false);
  });

  it("refuses a field the server decides", () => {
    expect(pay({ countsOn: "2026-10-01" }).success).toBe(false);
  });
});

describe("reverse-payment contract", () => {
  it("needs a reason, and words when the reason is Other", () => {
    expect(cancel({}).success).toBe(false);
    expect(cancel({ reasonCode: "WRONG_DETAILS" }).success).toBe(true);
    expect(cancel({ reasonCode: "OTHER" }).success).toBe(false);
    expect(cancel({ reasonCode: "OTHER", reasonText: "Reçu en double" }).success).toBe(true);
  });
});
