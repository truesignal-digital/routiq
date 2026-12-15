import { describe, expect, it } from "vitest";
import { issueStockCommand, issueStockPayload, returnStockCommand, returnStockPayload } from "./stock-issue.js";

const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "stock-issue-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};

const issue = {
  movementId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
  entryId: "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
  itemId: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
  quantity: 2,
  economicDate: "2026-12-14",
};
const workOrderId = "6ba7b813-9dad-11d1-80b4-00c04fd430c8";
const assetId = "6ba7b814-9dad-11d1-80b4-00c04fd430c8";

describe("issueStockPayload", () => {
  it("accepts an issue to a work order", () => {
    expect(issueStockPayload.safeParse({ ...issue, workOrderId }).success).toBe(true);
    expect(
      issueStockCommand.safeParse({ name: "issue-stock", version: 1, envelope, payload: { ...issue, workOrderId } })
        .success,
    ).toBe(true);
  });

  it("accepts an issue straight to a vehicle", () => {
    expect(issueStockPayload.safeParse({ ...issue, assetId }).success).toBe(true);
  });

  it("refuses neither or both targets", () => {
    expect(issueStockPayload.safeParse(issue).success).toBe(false);
    expect(issueStockPayload.safeParse({ ...issue, workOrderId, assetId }).success).toBe(false);
  });

  it("refuses a quantity that is not a whole positive number", () => {
    for (const quantity of [0, -1, 1.5]) {
      expect(issueStockPayload.safeParse({ ...issue, assetId, quantity }).success).toBe(false);
    }
  });

  it("refuses a field it does not know, such as a price: the store prices the issue", () => {
    expect(issueStockPayload.safeParse({ ...issue, assetId, unitPriceMinor: 5_000 }).success).toBe(false);
  });
});

describe("returnStockPayload", () => {
  const ret = {
    movementId: "6ba7b815-9dad-11d1-80b4-00c04fd430c8",
    entryId: "6ba7b816-9dad-11d1-80b4-00c04fd430c8",
    issueMovementId: issue.movementId,
    quantity: 1,
    economicDate: "2026-12-14",
  };

  it("accepts a return against one issue", () => {
    expect(returnStockPayload.safeParse(ret).success).toBe(true);
    expect(returnStockCommand.safeParse({ name: "return-stock", version: 1, envelope, payload: ret }).success).toBe(
      true,
    );
  });

  it("refuses a return without its issue or with no quantity", () => {
    const { issueMovementId: _omit, ...withoutIssue } = ret;
    expect(returnStockPayload.safeParse(withoutIssue).success).toBe(false);
    expect(returnStockPayload.safeParse({ ...ret, quantity: 0 }).success).toBe(false);
  });
});
