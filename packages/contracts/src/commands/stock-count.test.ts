import { describe, expect, it } from "vitest";
import {
  approveStockCountCommand,
  approveStockCountPayload,
  countStockCommand,
  countStockPayload,
  rejectStockCountPayload,
} from "./stock-count.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "stock-count-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};

const count = {
  countId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  itemId: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
  branchCode: "DLA",
  countedQuantity: 7,
};

describe("countStockPayload (#759)", () => {
  it("accepts a count with a reason, and one without (the server asks when it differs)", () => {
    expect(countStockPayload.safeParse({ ...count, reasonCode: "LOST" }).success).toBe(true);
    expect(countStockPayload.safeParse(count).success).toBe(true);
    expect(
      countStockCommand.safeParse({ name: "count-stock", version: 1, envelope, payload: { ...count, reasonCode: "DAMAGED" } })
        .success,
    ).toBe(true);
  });

  it("accepts an empty bin, refuses a negative or fractional count", () => {
    expect(countStockPayload.safeParse({ ...count, countedQuantity: 0 }).success).toBe(true);
    expect(countStockPayload.safeParse({ ...count, countedQuantity: 0, reasonCode: "VALUE_CORRECTION" }).success).toBe(false);
    for (const countedQuantity of [-1, 1.5]) {
      expect(countStockPayload.safeParse({ ...count, countedQuantity }).success).toBe(false);
    }
  });

  it("needs words for OTHER, and refuses a reason it does not know", () => {
    expect(countStockPayload.safeParse({ ...count, reasonCode: "OTHER" }).success).toBe(false);
    expect(countStockPayload.safeParse({ ...count, reasonCode: "OTHER", reasonText: "Rongé par la rouille" }).success).toBe(
      true,
    );
    expect(countStockPayload.safeParse({ ...count, reasonCode: "STOLEN" }).success).toBe(false);
  });

  it("never takes the counter or the system quantity from the client", () => {
    expect(countStockPayload.safeParse({ ...count, systemQuantity: 9 }).success).toBe(false);
  });
});

describe("approve and reject a count", () => {
  const decision = {
    countId: count.countId,
    movementId: "6ba7b813-9dad-11d1-80b4-00c04fd430c8",
    entryId: "6ba7b814-9dad-11d1-80b4-00c04fd430c8",
  };

  it("approves with client ids for the movement and the entry, and an optional note", () => {
    expect(approveStockCountPayload.safeParse(decision).success).toBe(true);
    expect(approveStockCountPayload.safeParse({ ...decision, note: "Vu au magasin" }).success).toBe(true);
    expect(approveStockCountPayload.safeParse({ countId: count.countId }).success).toBe(false);
    expect(
      approveStockCountCommand.safeParse({
        name: "approve-stock-count",
        version: 1,
        envelope: { ...envelope, expectedVersion: 1 },
        payload: decision,
      }).success,
    ).toBe(true);
  });

  it("rejects only with a reason", () => {
    expect(rejectStockCountPayload.safeParse({ countId: count.countId, reason: "Recompter" }).success).toBe(true);
    expect(rejectStockCountPayload.safeParse({ countId: count.countId, reason: "  " }).success).toBe(false);
    expect(rejectStockCountPayload.safeParse({ countId: count.countId }).success).toBe(false);
  });
});
