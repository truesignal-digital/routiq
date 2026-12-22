import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { PURCHASE_ORDER_LINES_MAX } from "./purchase-order.js";
import { stockQuantity } from "./stock-receipt.js";

/**
 * Why goods that came with a delivery did not go into the store. `OVER_ORDER`
 * is also what the server records for anything above what the order still
 * expects.
 */
export const PURCHASE_REFUSAL_REASONS = ["DAMAGED", "WRONG_ITEM", "OVER_ORDER"] as const;
export type PurchaseRefusalReason = (typeof PURCHASE_REFUSAL_REASONS)[number];

/** Goods found in order, counted by the person who received them. */
export const purchaseReceiptLine = z.strictObject({
  lineKey: z.uuid(),
  movementId: z.uuid(),
  quantity: stockQuantity,
});

/** Goods left with the supplier: of a line of the order, or of an item it never asked for. */
export const purchaseReceiptRefusal = z
  .strictObject({
    lineKey: z.uuid().optional(),
    itemId: z.uuid().optional(),
    quantity: stockQuantity,
    reason: z.enum(PURCHASE_REFUSAL_REASONS),
  })
  .refine((refusal) => (refusal.lineKey === undefined) !== (refusal.itemId === undefined), {
    message: "name either the order line or the item",
    path: ["lineKey"],
  });

/**
 * `receive-purchase-order.v1` (docs/specs/stock-management.md): one delivery
 * against an approved order. `lines` go into the order's store at the approved
 * prices, so there is no price here, and Money gets no expense: the supplier's
 * invoice is the only one.
 *
 * A delivery is a fact, so it is never refused for what the order has become
 * since: what the order no longer expects is kept on the receipt as not
 * accepted, with the warning `PURCHASE_RECEIPT_OVER_ORDER`, and moves no stock.
 */
export const receivePurchaseOrderPayload = z
  .strictObject({
    orderId: z.uuid(),
    receiptId: z.uuid(),
    /** The entry that says the goods are received and not invoiced; unused when they are worth 0. */
    entryId: z.uuid(),
    economicDate: z.iso.date(),
    /** The number printed on the supplier's delivery note. */
    deliveryNoteNumber: z.string().trim().min(1).max(80).optional(),
    lines: z.array(purchaseReceiptLine).max(PURCHASE_ORDER_LINES_MAX),
    refusals: z.array(purchaseReceiptRefusal).max(PURCHASE_ORDER_LINES_MAX),
  })
  .refine((payload) => payload.lines.length + payload.refusals.length > 0, {
    message: "a delivery holds at least one line",
    path: ["lines"],
  })
  .refine((payload) => new Set(payload.lines.map((line) => line.lineKey)).size === payload.lines.length, {
    message: "each order line appears once",
    path: ["lines"],
  })
  .refine((payload) => new Set(payload.lines.map((line) => line.movementId)).size === payload.lines.length, {
    message: "each line needs its own movementId",
    path: ["lines"],
  });

export const receivePurchaseOrderCommand = z.strictObject({
  name: z.literal("receive-purchase-order"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: receivePurchaseOrderPayload,
});

export type ReceivePurchaseOrderPayload = z.infer<typeof receivePurchaseOrderPayload>;
