import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { stockQuantity, stockUnitPriceMinor } from "./stock-receipt.js";

/**
 * The mark an opening receipt carries in `stock_movements.reason_code`
 * (docs/specs/stock.md, "Opening stock"): a RECEIPT of parts that were
 * already on the shelf at go-live, with a price and no entry in Money.
 */
export const OPENING_STOCK_REASON = "OPENING_STOCK" as const;

/**
 * `record-opening-stock.v1` (docs/specs/stock.md, owner decision 2026-12-15
 * on Proposed 4): parts already on the shelf when the workspace starts using
 * Stock. One part per opening receipt. The server writes a RECEIPT movement
 * marked opening into the branch's default store at quantity × unit price and
 * updates the store's balance; it writes nothing in Money, because those parts
 * were paid for before ROUTIQ. No supplier, no payment method, no invoice.
 *
 * Direction and the Administrateur record it. The client mints the movement's
 * id, so an offline replay is the same opening receipt.
 */
export const recordOpeningStockPayload = z
  .strictObject({
    movementId: z.uuid(),
    itemId: z.uuid(),
    /** The branch whose default store ("Magasin principal") holds the parts. */
    branchCode: z.string().min(1).max(40),
    quantity: stockQuantity,
    unitPriceMinor: stockUnitPriceMinor,
    economicDate: z.iso.date(),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .refine((payload) => Number.isSafeInteger(payload.quantity * payload.unitPriceMinor), {
    message: "quantity × unitPriceMinor must be a safe integer",
    path: ["unitPriceMinor"],
  });

export const recordOpeningStockCommand = z.strictObject({
  name: z.literal("record-opening-stock"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: recordOpeningStockPayload,
});

export type RecordOpeningStockPayload = z.infer<typeof recordOpeningStockPayload>;
export type RecordOpeningStockCommand = z.infer<typeof recordOpeningStockCommand>;
