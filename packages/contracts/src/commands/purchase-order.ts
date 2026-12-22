import { z } from "zod";
import { commandEnvelope, moneyMinor } from "../envelope.js";
import { stockQuantity } from "./stock-receipt.js";

/** The most lines one purchase order may carry (docs/specs/stock-management.md). */
export const PURCHASE_ORDER_LINES_MAX = 50;

/**
 * What a revision of a purchase order can be. A revision holds the supplier,
 * the lines and the prices somebody asked for; only its state changes. S1 has
 * one waiting revision at a time per order.
 */
export const PURCHASE_REVISION_STATES = ["SUBMITTED", "APPROVED", "REJECTED", "WITHDRAWN"] as const;
export type PurchaseRevisionState = (typeof PURCHASE_REVISION_STATES)[number];

/**
 * How a revision was approved: by a second person (`REVIEWED`), by the
 * Director who submitted it (`SELF_APPROVED`), or without a new review because
 * the change stayed inside what was already approved (`KEPT_APPROVAL`).
 */
export const PURCHASE_DECISION_KINDS = ["REVIEWED", "SELF_APPROVED", "KEPT_APPROVAL"] as const;
export type PurchaseDecisionKind = (typeof PURCHASE_DECISION_KINDS)[number];

const reasonText = z.string().trim().min(1).max(500);

export const purchaseOrderLine = z.strictObject({
  /** Names the line across revisions, so a receipt keeps pointing at it. */
  lineKey: z.uuid(),
  itemId: z.uuid(),
  quantity: stockQuantity,
  /** XAF per unit; 0 for something the supplier gives free. */
  unitPriceMinor: moneyMinor.nonnegative().max(Number.MAX_SAFE_INTEGER),
});

/** Exact, so a total past what a number holds is refused rather than rounded. */
export function purchaseOrderTotal(lines: readonly { quantity: number; unitPriceMinor: number }[]): bigint {
  return lines.reduce((total, line) => total + BigInt(line.quantity) * BigInt(line.unitPriceMinor), 0n);
}

/**
 * `submit-purchase-order.v1` (docs/specs/stock-management.md):
 * asks for approval to order these parts from this supplier, for the default
 * store of a branch. It always waits, whatever the amount and whoever asks.
 * It moves no stock and no money.
 *
 * With a new `orderId` it opens the order and draws its number. With the id of
 * an order whose last revision was rejected it submits the corrected version:
 * the order keeps its number, its branch and who first asked for it, and the
 * envelope carries `expectedVersion`.
 */
export const submitPurchaseOrderPayload = z
  .strictObject({
    orderId: z.uuid(),
    revisionId: z.uuid(),
    /** The branch whose default store ("Magasin principal") takes the parts. */
    branchCode: z.string().min(1).max(40),
    supplierId: z.uuid(),
    lines: z.array(purchaseOrderLine).min(1).max(PURCHASE_ORDER_LINES_MAX),
  })
  .refine((payload) => new Set(payload.lines.map((line) => line.lineKey)).size === payload.lines.length, {
    message: "each line needs its own lineKey",
    path: ["lines"],
  })
  .refine(
    (payload) =>
      payload.lines.some((line) => !Number.isSafeInteger(line.quantity) || !Number.isSafeInteger(line.unitPriceMinor)) ||
      purchaseOrderTotal(payload.lines) <= BigInt(Number.MAX_SAFE_INTEGER),
    { message: "the order's total is too large", path: ["lines"] },
  );

/** `approve-purchase-order.v1`: a second person agrees to the waiting revision. */
export const approvePurchaseOrderPayload = z.strictObject({
  orderId: z.uuid(),
  revisionId: z.uuid(),
  note: reasonText.optional(),
});

/** `reject-purchase-order.v1`: refused with a reason; it can be corrected and submitted again. */
export const rejectPurchaseOrderPayload = z.strictObject({
  orderId: z.uuid(),
  revisionId: z.uuid(),
  reason: reasonText,
});

/**
 * `self-approve-purchase-order.v1`: a Director approves the revision they
 * submitted themselves, for a company with nobody else to ask. A command of
 * its own, so the history says it was not reviewed by a second person.
 */
export const selfApprovePurchaseOrderPayload = z.strictObject({
  orderId: z.uuid(),
  revisionId: z.uuid(),
});

/** `cancel-purchase-order.v1`: nothing more is expected from this order. */
export const cancelPurchaseOrderPayload = z.strictObject({
  orderId: z.uuid(),
  reason: reasonText,
});

export const submitPurchaseOrderCommand = z.strictObject({
  name: z.literal("submit-purchase-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: submitPurchaseOrderPayload,
});

export const approvePurchaseOrderCommand = z.strictObject({
  name: z.literal("approve-purchase-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: approvePurchaseOrderPayload,
});

export const rejectPurchaseOrderCommand = z.strictObject({
  name: z.literal("reject-purchase-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: rejectPurchaseOrderPayload,
});

export const selfApprovePurchaseOrderCommand = z.strictObject({
  name: z.literal("self-approve-purchase-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: selfApprovePurchaseOrderPayload,
});

export const cancelPurchaseOrderCommand = z.strictObject({
  name: z.literal("cancel-purchase-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: cancelPurchaseOrderPayload,
});

export type PurchaseOrderLineInput = z.infer<typeof purchaseOrderLine>;
export type SubmitPurchaseOrderPayload = z.infer<typeof submitPurchaseOrderPayload>;
export type ApprovePurchaseOrderPayload = z.infer<typeof approvePurchaseOrderPayload>;
export type RejectPurchaseOrderPayload = z.infer<typeof rejectPurchaseOrderPayload>;
export type SelfApprovePurchaseOrderPayload = z.infer<typeof selfApprovePurchaseOrderPayload>;
export type CancelPurchaseOrderPayload = z.infer<typeof cancelPurchaseOrderPayload>;
