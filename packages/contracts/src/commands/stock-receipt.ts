import { z } from "zod";
import { commandEnvelope, moneyMinor } from "../envelope.js";
import { cancellationReasonCode } from "./reverse-entry.js";

/**
 * The kinds of `stock_movements` row (docs/specs/stock.md). Receipts, returns
 * and found stock are positive; issues, receipt reversals and shrinkage are
 * negative. A transfer leaves one store as TRANSFER_OUT and enters the other
 * as TRANSFER_IN. A store's balance is the sum of its movements.
 */
export const STOCK_MOVEMENT_KINDS = [
  "RECEIPT",
  "RECEIPT_REVERSAL",
  "ISSUE",
  "RETURN",
  "ADJUSTMENT",
  "TRANSFER_OUT",
  "TRANSFER_IN",
] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

/** `NEGATIVE_BALANCE`: the movement took the store's balance below zero. */
export const STOCK_MOVEMENT_FLAGS = ["NEGATIVE_BALANCE"] as const;
export type StockMovementFlag = (typeof STOCK_MOVEMENT_FLAGS)[number];

/** The largest quantity one receipt may carry; parts are counted in whole units. */
export const STOCK_QUANTITY_MAX = 1_000_000;

/** A whole, positive quantity of the part's unit. */
export const stockQuantity = z.number().int().positive().max(STOCK_QUANTITY_MAX);

/** XAF per unit, above 0: a free part enters the store by a count (docs/specs/stock.md). */
export const stockUnitPriceMinor = moneyMinor.positive().max(Number.MAX_SAFE_INTEGER);

export const STOCK_PAYMENT_METHODS = ["CASH", "MOMO", "OM", "BANK", "OTHER"] as const;

const receiveStockV1Fields = z.strictObject({
  movementId: z.uuid(),
  entryId: z.uuid(),
  itemId: z.uuid(),
  /** The receiving branch; its default store ("Magasin principal") takes the parts. */
  branchCode: z.string().min(1).max(40),
  quantity: stockQuantity,
  unitPriceMinor: stockUnitPriceMinor,
  economicDate: z.iso.date(),
  supplierName: z.string().trim().min(1).max(160),
  paymentMethod: z.enum(STOCK_PAYMENT_METHODS),
  paymentReference: z.string().trim().min(1).max(160).optional(),
  warrantyStartDate: z.iso.date().optional(),
  warrantyEndDate: z.iso.date().optional(),
  warrantyKmLimit: z.number().int().positive().max(10_000_000).optional(),
});

interface ReceiptRuleFields {
  quantity: number;
  unitPriceMinor: number;
  warrantyStartDate?: string | undefined;
  warrantyEndDate?: string | undefined;
}

/** What every version of a receipt must satisfy across its fields. */
function withReceiptRules<S extends z.ZodType<ReceiptRuleFields>>(fields: S) {
  return fields
    .refine((payload) => Number.isSafeInteger(payload.quantity * payload.unitPriceMinor), {
      message: "quantity × unitPriceMinor must be a safe integer",
      path: ["unitPriceMinor"],
    })
    .refine(
      (payload) =>
        payload.warrantyStartDate === undefined ||
        payload.warrantyEndDate === undefined ||
        payload.warrantyStartDate <= payload.warrantyEndDate,
      { message: "warrantyEndDate must not be before warrantyStartDate", path: ["warrantyEndDate"] },
    );
}

/**
 * `receive-stock.v1` (docs/specs/stock.md, #757): parts that arrived at the
 * branch's store, with the supplier invoice. One part per receipt; a delivery
 * of several parts is several receipts. The client mints the movement's and
 * the invoice entry's ids, so an offline replay is the same receipt.
 *
 * The server writes a RECEIPT movement into the branch's default store, the
 * store's balance, and one EXPENSE entry in Money (category STOCK_PURCHASE,
 * amount = quantity × unit price, the supplier as its counterparty) under
 * record-expense's approval rules. The invoice photo travels as the
 * envelope's `sourceArtifactIds`.
 *
 * The warranty is optional: the same fields as a vehicle's warranty. Its
 * supplier is the receipt's supplier.
 */
export const receiveStockPayload = withReceiptRules(receiveStockV1Fields);

/**
 * `receive-stock.v2` (#754, ADR-0016): the same receipt, its supplier picked
 * from the list. The server writes the supplier's name at that moment beside
 * the id on the movement and on the invoice, so a later rename leaves what the
 * receipt said alone. v1 keeps the typed name, for queued envelopes and older
 * clients; it is never matched to a supplier.
 */
export const receiveStockPayloadV2 = withReceiptRules(
  receiveStockV1Fields.omit({ supplierName: true }).extend({ supplierId: z.uuid() }),
);

/** The invoice amount of a receipt: quantity × unit price, in XAF (exponent 0). */
export function receiptTotalMinor(payload: Pick<ReceiveStockPayload, "quantity" | "unitPriceMinor">): number {
  return payload.quantity * payload.unitPriceMinor;
}

/**
 * `reverse-stock-receipt.v1`: takes a whole receipt back out of the store at
 * its own value, and reverses its invoice in Money with the same reason
 * (reverse-entry's list). A receipt is reversed at most once; the original
 * stays, marked reversed.
 */
export const reverseStockReceiptPayload = z
  .strictObject({
    receiptMovementId: z.uuid(),
    reversalMovementId: z.uuid(),
    /** The id of the reversal entry in Money, when the invoice is posted. */
    reversalEntryId: z.uuid(),
    reasonCode: cancellationReasonCode,
    reasonText: z.string().trim().min(1).max(500).optional(),
  })
  .refine((payload) => payload.reasonCode !== "OTHER" || payload.reasonText !== undefined, {
    message: "reasonText is required when reasonCode is OTHER",
    path: ["reasonText"],
  });

export const receiveStockCommand = z.strictObject({
  name: z.literal("receive-stock"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: receiveStockPayload,
});

export const receiveStockCommandV2 = z.strictObject({
  name: z.literal("receive-stock"),
  version: z.literal(2),
  envelope: commandEnvelope,
  payload: receiveStockPayloadV2,
});

export const reverseStockReceiptCommand = z.strictObject({
  name: z.literal("reverse-stock-receipt"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: reverseStockReceiptPayload,
});

export type ReceiveStockPayload = z.infer<typeof receiveStockPayload>;
export type ReceiveStockPayloadV2 = z.infer<typeof receiveStockPayloadV2>;
export type ReverseStockReceiptPayload = z.infer<typeof reverseStockReceiptPayload>;
export type ReceiveStockCommand = z.infer<typeof receiveStockCommand>;
export type ReceiveStockCommandV2 = z.infer<typeof receiveStockCommandV2>;
export type ReverseStockReceiptCommand = z.infer<typeof reverseStockReceiptCommand>;
