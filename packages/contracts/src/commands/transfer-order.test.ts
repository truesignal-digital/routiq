import { describe, expect, it } from "vitest";
import {
  confirmTransferArrivalPayload,
  dispatchTransferPayload,
  rejectTransferOrderPayload,
  settleTransferDiscrepancyPayload,
  submitTransferOrderCommand,
  submitTransferOrderPayload,
  TRANSFER_ORDER_LINES_MAX,
} from "./transfer-order.js";

const uuid = (n: number) => `6ba7b810-9dad-11d1-80b4-${String(n).padStart(12, "0")}`;
const envelope = {
  commandId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  idempotencyKey: "transfer-order-command",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
};
const line = (n: number, extra: Record<string, unknown> = {}) => ({ lineKey: uuid(100 + n), itemId: uuid(200 + n), quantity: 10, ...extra });
const moved = (n: number, extra: Record<string, unknown> = {}) => ({ lineKey: uuid(100 + n), movementId: uuid(300 + n), quantity: 9, ...extra });
const transfer = { transferId: uuid(1), sourceBranchCode: "DLA", destinationBranchCode: "YDE", lines: [line(1), line(2)] };
const dispatch = { transferId: uuid(1), economicDate: "2026-12-22", lines: [moved(1), moved(2)] };
const settlement = {
  transferId: uuid(1),
  settlementId: uuid(2),
  lineKey: uuid(101),
  outcome: "LOST",
  quantity: 1,
  reason: "Tombé du camion",
  economicDate: "2026-12-22",
  movementId: uuid(3),
  entryId: uuid(4),
};

describe("submitTransferOrderPayload", () => {
  it("accepts parts going from one branch to another", () => {
    expect(submitTransferOrderCommand.safeParse({ name: "submit-transfer-order", version: 1, envelope, payload: transfer }).success).toBe(true);
  });

  it("refuses one branch at both ends", () => {
    expect(submitTransferOrderPayload.safeParse({ ...transfer, destinationBranchCode: "DLA" }).success).toBe(false);
  });

  it("refuses no line, too many, and a line key or a part used twice", () => {
    const many = Array.from({ length: TRANSFER_ORDER_LINES_MAX + 1 }, (_, n) => line(n));
    expect(submitTransferOrderPayload.safeParse({ ...transfer, lines: many.slice(1) }).success).toBe(true);
    for (const lines of [[], many, [line(1), line(2, { lineKey: uuid(101) })], [line(1), line(2, { itemId: uuid(201) })]]) {
      expect(submitTransferOrderPayload.safeParse({ ...transfer, lines }).success).toBe(false);
    }
  });

  it("refuses a quantity that is no count, and a tenant or person from the client", () => {
    for (const quantity of [0, -1, 1.5]) {
      expect(submitTransferOrderPayload.safeParse({ ...transfer, lines: [line(1, { quantity })] }).success).toBe(false);
    }
    for (const extra of [{ workspaceId: uuid(9) }, { requesterPrincipalId: uuid(9) }]) {
      expect(submitTransferOrderPayload.safeParse({ ...transfer, ...extra }).success).toBe(false);
    }
  });
});

describe("dispatch, arrival and settlement payloads", () => {
  it("name each line and each movement once", () => {
    const arrival = { ...dispatch, confirmationId: uuid(5), sourceEntryId: uuid(6), destinationEntryId: uuid(7) };
    expect(dispatchTransferPayload.safeParse(dispatch).success).toBe(true);
    expect(confirmTransferArrivalPayload.safeParse(arrival).success).toBe(true);
    for (const lines of [[], [moved(1), moved(2, { lineKey: uuid(101) })], [moved(1), moved(2, { movementId: uuid(301) })]]) {
      expect(dispatchTransferPayload.safeParse({ ...dispatch, lines }).success).toBe(false);
      expect(confirmTransferArrivalPayload.safeParse({ ...arrival, lines }).success).toBe(false);
    }
  });

  it("want a known outcome and a reason", () => {
    expect(settleTransferDiscrepancyPayload.safeParse(settlement).success).toBe(true);
    expect(settleTransferDiscrepancyPayload.safeParse({ ...settlement, outcome: "STOLEN" }).success).toBe(false);
    expect(settleTransferDiscrepancyPayload.safeParse({ ...settlement, reason: "  " }).success).toBe(false);
    expect(rejectTransferOrderPayload.safeParse({ transferId: uuid(1), reason: "" }).success).toBe(false);
  });
});
