import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { cancellationReasonCode } from "../commands/reverse-entry.js";
import { STOCK_MOVEMENT_FLAGS, STOCK_MOVEMENT_KINDS, STOCK_PAYMENT_METHODS } from "../commands/stock-receipt.js";
import { recordArtifact } from "./artifacts.js";
import { listQuery, listResponse } from "./list.js";

/** The store a movement went in or out of. */
export const stockMovementLocation = z.object({
  id: z.uuid(),
  name: z.string(),
  branchId: z.uuid(),
});

/**
 * One movement as a part's history lists it (#757). Quantity and value are
 * signed: a receipt is positive, its reversal negative. `unitPriceMinor` is
 * the receipt's price per unit (its value over its quantity, exact for a
 * receipt and its reversal). A receipt that was taken back keeps its row,
 * with `reversedByMovementId` set; the reversal row names it in
 * `reversesMovementId`.
 */
export const stockMovementListItem = z.object({
  id: z.uuid(),
  movementNumber: z.number().int().positive(),
  kind: z.enum(STOCK_MOVEMENT_KINDS),
  economicDate: z.iso.date(),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int().nullable(),
  valueMinor: z.number().int(),
  currency: z.string(),
  supplierName: z.string().nullable(),
  warrantyEndDate: z.iso.date().nullable(),
  flags: z.array(z.enum(STOCK_MOVEMENT_FLAGS)),
  reversesMovementId: z.uuid().nullable(),
  reversedByMovementId: z.uuid().nullable(),
  location: stockMovementLocation,
});

/** `GET /v1/inventory-items/:itemId/movements`: newest first, by date then number. */
export const stockMovementListQuery = listQuery({}, { defaultLimit: 50 });
export const stockMovementListResponse = listResponse(stockMovementListItem);

/** The receipt's invoice in Money, as the receipt shows it. */
export const stockMovementEntry = z.object({
  id: z.uuid(),
  entryNumber: z.string(),
  status: z.enum(["SUBMITTED", "POSTED", "REJECTED", "REVERSED"]),
  amountMinor: z.number().int(),
  paymentMethod: z.enum(STOCK_PAYMENT_METHODS),
  paymentReference: z.string().nullable(),
  /** The reversal entry, once the invoice was taken back. */
  reversalEntryId: z.uuid().nullable(),
});

/**
 * `GET /v1/stock/movements/:movementId`: one movement with its part, its
 * invoice entry, the files of the command that recorded it (the invoice
 * photo) and the warranty (#757).
 */
export const stockMovementDetail = stockMovementListItem.extend({
  item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
  warrantyStartDate: z.iso.date().nullable(),
  warrantyKmLimit: z.number().int().nullable(),
  reasonCode: cancellationReasonCode.nullable(),
  reasonText: z.string().nullable(),
  entry: stockMovementEntry.nullable(),
  evidence: z.array(recordArtifact),
  createdAt: z.iso.datetime({ offset: true }),
});

export type StockMovementListItem = z.infer<typeof stockMovementListItem>;
export type StockMovementListResponse = z.infer<typeof stockMovementListResponse>;
export type StockMovementListQuery = z.input<typeof stockMovementListQuery>;
export type StockMovementDetail = z.infer<typeof stockMovementDetail>;
export type StockMovementEntry = z.infer<typeof stockMovementEntry>;
