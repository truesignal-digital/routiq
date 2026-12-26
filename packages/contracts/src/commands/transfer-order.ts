import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { stockQuantity } from "./stock-receipt.js";

/** The most lines one transfer order may carry (docs/specs/stock-management.md). */
export const TRANSFER_ORDER_LINES_MAX = 50;

/** What became of units that left the source store and never arrived. */
export const TRANSFER_SETTLEMENT_OUTCOMES = ["BACK_AT_SOURCE", "LOST", "DAMAGED"] as const;
export type TransferSettlementOutcome = (typeof TRANSFER_SETTLEMENT_OUTCOMES)[number];

const reasonText = z.string().trim().min(1).max(500);

export const transferOrderLine = z.strictObject({
  /** Names the line, so a dispatch and an arrival keep pointing at it. */
  lineKey: z.uuid(),
  itemId: z.uuid(),
  quantity: stockQuantity,
});

/** Units of a line that somebody counted, leaving one store or arriving at the other. */
export const transferMovedLine = z.strictObject({
  lineKey: z.uuid(),
  movementId: z.uuid(),
  quantity: stockQuantity,
});

function eachOnce<Line>(lines: readonly Line[], key: (line: Line) => string): boolean {
  return new Set(lines.map(key)).size === lines.length;
}

const movedLines = z
  .array(transferMovedLine)
  .min(1)
  .max(TRANSFER_ORDER_LINES_MAX)
  .refine((lines) => eachOnce(lines, (line) => line.lineKey), { message: "each transfer line appears once" })
  .refine((lines) => eachOnce(lines, (line) => line.movementId), { message: "each line needs its own movementId" });

/**
 * `submit-transfer-order.v1` (docs/specs/stock-management.md): asks to move
 * stock from the default store of one branch to the default store of another.
 * Somebody at either end may ask. It always waits for a second person of the
 * source branch, moves no stock, and is never edited afterwards. Its units are
 * held against other transfers until it is dispatched, rejected or cancelled:
 * asking for more than the source store can still give is
 * `TRANSFER_OVER_AVAILABLE`. The workshop may still use held units.
 */
export const submitTransferOrderPayload = z
  .strictObject({
    transferId: z.uuid(),
    sourceBranchCode: z.string().min(1).max(40),
    destinationBranchCode: z.string().min(1).max(40),
    lines: z.array(transferOrderLine).min(1).max(TRANSFER_ORDER_LINES_MAX),
  })
  .refine((payload) => payload.sourceBranchCode !== payload.destinationBranchCode, {
    message: "a transfer runs between two different stores",
    path: ["destinationBranchCode"],
  })
  .refine((payload) => eachOnce(payload.lines, (line) => line.lineKey), {
    message: "each line needs its own lineKey",
    path: ["lines"],
  })
  .refine((payload) => eachOnce(payload.lines, (line) => line.itemId), {
    message: "each item appears once",
    path: ["lines"],
  });

/**
 * `approve-transfer-order.v1`: somebody of the source branch, other than the
 * requester, agrees. Refused with `TRANSFER_OVER_AVAILABLE` when the store can
 * no longer give what was asked.
 */
export const approveTransferOrderPayload = z.strictObject({
  transferId: z.uuid(),
  note: reasonText.optional(),
});

/** `reject-transfer-order.v1`: refused with a reason. */
export const rejectTransferOrderPayload = z.strictObject({ transferId: z.uuid(), reason: reasonText });

/** `cancel-transfer-order.v1`: called off before anything left the source store. */
export const cancelTransferOrderPayload = z.strictObject({ transferId: z.uuid(), reason: reasonText });

/**
 * `dispatch-transfer.v1`: the one dispatch. `quantity` is what was loaded, and
 * all of it leaves the store. More than the approved quantity, or than the
 * books say the store holds, is refused with `TRANSFER_DISPATCH_OVER_LIMIT`.
 * Less is the storekeeper's choice: what is not sent, or a line left out, lapses.
 */
export const dispatchTransferPayload = z.strictObject({
  transferId: z.uuid(),
  economicDate: z.iso.date(),
  lines: movedLines,
});

/**
 * `confirm-transfer-arrival.v1`: what the destination counted, in one or
 * several confirmations. At most what is still in transit enters the store;
 * anything above is kept on the confirmation with the warning
 * `TRANSFER_ARRIVAL_OVER_DISPATCH`. Money gets two allocation entries, one per
 * branch, unused when the units are worth 0.
 */
export const confirmTransferArrivalPayload = z.strictObject({
  transferId: z.uuid(),
  confirmationId: z.uuid(),
  sourceEntryId: z.uuid(),
  destinationEntryId: z.uuid(),
  economicDate: z.iso.date(),
  lines: movedLines,
});

/**
 * `settle-transfer-discrepancy.v1`: a manager of the source branch, who neither
 * dispatched nor confirmed, says what became of units of one line still in
 * transit. `BACK_AT_SOURCE` returns them to the source store; `LOST` and
 * `DAMAGED` write their value off on the source branch.
 */
export const settleTransferDiscrepancyPayload = z.strictObject({
  transferId: z.uuid(),
  settlementId: z.uuid(),
  lineKey: z.uuid(),
  outcome: z.enum(TRANSFER_SETTLEMENT_OUTCOMES),
  quantity: stockQuantity,
  reason: reasonText,
  economicDate: z.iso.date(),
  /** The units going back into the source store; unused for a loss. */
  movementId: z.uuid(),
  /** The write-off; unused when the units go back or are worth 0. */
  entryId: z.uuid(),
});

export const submitTransferOrderCommand = z.strictObject({
  name: z.literal("submit-transfer-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: submitTransferOrderPayload,
});

export const approveTransferOrderCommand = z.strictObject({
  name: z.literal("approve-transfer-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: approveTransferOrderPayload,
});

export const rejectTransferOrderCommand = z.strictObject({
  name: z.literal("reject-transfer-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: rejectTransferOrderPayload,
});

export const cancelTransferOrderCommand = z.strictObject({
  name: z.literal("cancel-transfer-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: cancelTransferOrderPayload,
});

export const dispatchTransferCommand = z.strictObject({
  name: z.literal("dispatch-transfer"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: dispatchTransferPayload,
});

export const confirmTransferArrivalCommand = z.strictObject({
  name: z.literal("confirm-transfer-arrival"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: confirmTransferArrivalPayload,
});

export const settleTransferDiscrepancyCommand = z.strictObject({
  name: z.literal("settle-transfer-discrepancy"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: settleTransferDiscrepancyPayload,
});

export type TransferOrderLineInput = z.infer<typeof transferOrderLine>;
export type TransferMovedLine = z.infer<typeof transferMovedLine>;
export type SubmitTransferOrderPayload = z.infer<typeof submitTransferOrderPayload>;
export type ApproveTransferOrderPayload = z.infer<typeof approveTransferOrderPayload>;
export type RejectTransferOrderPayload = z.infer<typeof rejectTransferOrderPayload>;
export type CancelTransferOrderPayload = z.infer<typeof cancelTransferOrderPayload>;
export type DispatchTransferPayload = z.infer<typeof dispatchTransferPayload>;
export type ConfirmTransferArrivalPayload = z.infer<typeof confirmTransferArrivalPayload>;
export type SettleTransferDiscrepancyPayload = z.infer<typeof settleTransferDiscrepancyPayload>;
