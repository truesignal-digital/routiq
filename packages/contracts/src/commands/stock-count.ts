import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { STOCK_QUANTITY_MAX } from "./stock-receipt.js";

/**
 * Why a count differs from the system (docs/specs/stock.md, #759): damaged,
 * lost, found, an earlier entry was wrong, or something else, said in words.
 */
export const STOCK_COUNT_REASON_CODES = ["DAMAGED", "LOST", "FOUND", "ENTRY_ERROR", "OTHER"] as const;
/** VALUE_CORRECTION is assigned by the server, never chosen on a count form. */
export const STORED_STOCK_COUNT_REASONS = [...STOCK_COUNT_REASON_CODES, "VALUE_CORRECTION"] as const;
export type StockCountReasonCode = (typeof STOCK_COUNT_REASON_CODES)[number];

/**
 * A count waits (`SUBMITTED`) until an Administrateur decides it; a count equal
 * to the system is stored `APPROVED` at once unless an empty bin still carries value.
 */
export const STOCK_COUNT_STATUSES = ["SUBMITTED", "APPROVED", "REJECTED"] as const;
export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];

/** What a person counted on the shelf: a whole number, 0 for an empty bin. */
export const countedQuantity = z.number().int().nonnegative().max(STOCK_QUANTITY_MAX);

const reasonText = z.string().trim().min(1).max(500);

const countStockV1Fields = z.strictObject({
  countId: z.uuid(),
  itemId: z.uuid(),
  /** The branch whose default store was counted. */
  branchCode: z.string().min(1).max(40),
  countedQuantity,
  reasonCode: z.enum(STOCK_COUNT_REASON_CODES).optional(),
  reasonText: reasonText.optional(),
});

/** What every version of a count must satisfy across its fields. */
function withCountRules<S extends z.ZodType<{ reasonCode?: string | undefined; reasonText?: string | undefined }>>(fields: S) {
  return fields.refine((payload) => payload.reasonCode !== "OTHER" || payload.reasonText !== undefined, {
    message: "reasonText is required when reasonCode is OTHER",
    path: ["reasonText"],
  });
}

/**
 * `count-stock.v1` (docs/specs/stock.md, #759): the quantity a person counted
 * of one part in the default store ("Magasin principal") of a branch. A fact,
 * queued offline like a receipt: the client mints the count's id.
 *
 * The server stores the system quantity at the time of the count beside it.
 * When the two differ the count waits as SUBMITTED for an Administrateur and
 * needs a reason (the server refuses a missing one with
 * STOCK_COUNT_REASON_REQUIRED, since only it knows the system quantity); the
 * balance does not change until the count is approved. A count equal to the
 * system needs no reason. A zero count with residual value still waits for approval.
 */
export const countStockPayload = withCountRules(countStockV1Fields);

/**
 * `count-stock.v2`: the same count, with the quantity its form showed for the
 * store. When the store holds another quantity by the time the count arrives,
 * the counter compared the shelf with a figure that was already wrong: the
 * count is refused with STOCK_COUNT_STALE and nothing is written. v1 keeps
 * working for older clients.
 */
export const countStockPayloadV2 = withCountRules(
  // A store may owe units, so the quantity shown may be below zero.
  countStockV1Fields.extend({ shownQuantity: z.number().int() }),
);

/**
 * `approve-stock-count.v1`: an Administrateur accepts a waiting count. The
 * server writes an ADJUSTMENT movement of `counted − system`, priced at
 * the store's current average (`adjustStock`; a count of 0 sets the value to
 * 0), the store's balance, and, when the value moved, one allocation entry
 * (the opposite of the change on the branch in STOCK_ADJUSTMENT, the change
 * itself in STOCK_PURCHASE). The
 * client mints the movement's and the entry's ids; a difference worth 0 writes
 * no entry and `entryId` is then unused.
 *
 * Nobody approves their own count (MAKER_CANNOT_APPROVE). Direction decides a
 * count only when an Administrateur made it (STOCK_COUNT_ADMIN_DECIDES).
 *
 * Owner decision (#843, 2026-12-17): a count the store balance has moved past
 * since it was made, even by moves that net to zero, is refused with STOCK_COUNT_STALE and nothing
 * is written; it can still be rejected, and someone counts again. The
 * payload does not change.
 */
export const approveStockCountPayload = z.strictObject({
  countId: z.uuid(),
  movementId: z.uuid(),
  entryId: z.uuid(),
  note: z.string().trim().min(1).max(500).optional(),
});

/** `reject-stock-count.v1`: the count is refused with a reason; no movement. */
export const rejectStockCountPayload = z.strictObject({
  countId: z.uuid(),
  reason: reasonText,
});

export const countStockCommand = z.strictObject({
  name: z.literal("count-stock"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: countStockPayload,
});

export const countStockCommandV2 = z.strictObject({
  name: z.literal("count-stock"),
  version: z.literal(2),
  envelope: commandEnvelope,
  payload: countStockPayloadV2,
});

export const approveStockCountCommand = z.strictObject({
  name: z.literal("approve-stock-count"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: approveStockCountPayload,
});

export const rejectStockCountCommand = z.strictObject({
  name: z.literal("reject-stock-count"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: rejectStockCountPayload,
});

export type CountStockPayload = z.infer<typeof countStockPayload>;
export type CountStockPayloadV2 = z.infer<typeof countStockPayloadV2>;
export type ApproveStockCountPayload = z.infer<typeof approveStockCountPayload>;
export type RejectStockCountPayload = z.infer<typeof rejectStockCountPayload>;
export type CountStockCommand = z.infer<typeof countStockCommand>;
export type CountStockCommandV2 = z.infer<typeof countStockCommandV2>;
export type ApproveStockCountCommand = z.infer<typeof approveStockCountCommand>;
export type RejectStockCountCommand = z.infer<typeof rejectStockCountCommand>;
