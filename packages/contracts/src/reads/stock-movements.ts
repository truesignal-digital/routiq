import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { OPENING_STOCK_REASON } from "../commands/opening-stock.js";
import { cancellationReasonCode } from "../commands/reverse-entry.js";
import { STORED_STOCK_COUNT_REASONS } from "../commands/stock-count.js";
import { STOCK_MOVEMENT_FLAGS, STOCK_MOVEMENT_KINDS, STOCK_PAYMENT_METHODS } from "../commands/stock-receipt.js";
import type { Role } from "../roles.js";
import { recordArtifact } from "./artifacts.js";
import { historyActor } from "./history.js";
import { listQuery, listResponse } from "./list.js";

/**
 * Who reads what the store's parts are worth (docs/specs/stock.md, Proposed 2,
 * accepted by the owner): unit price, value and the invoice amount go to
 * Direction, the Administrateur and Finance. The Technicien reads quantities
 * only (#834); the counter and drivers have no Stock access at all.
 */
export const STOCK_VALUE_ROLES = ["DIRECTOR", "ADMIN", "FINANCE"] as const satisfies readonly Role[];

export function seesStockValue(role: Role | undefined): boolean {
  return role !== undefined && (STOCK_VALUE_ROLES as readonly Role[]).includes(role);
}

/** The store a movement went in or out of. */
export const stockMovementLocation = z.object({
  id: z.uuid(),
  name: z.string(),
  branchId: z.uuid(),
});

/** The vehicle an issue or a return went to or came from (#758). */
export const stockMovementAsset = z.object({
  id: z.uuid(),
  assetCode: z.string(),
  registrationNumber: z.string().nullable(),
});

/** The work order an issue or a return belongs to; its number is the workspace's (#608). */
export const stockMovementWorkOrder = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
});

/**
 * What a part's history shows on an ADJUSTMENT row (#759): the count behind
 * it, its reason, who counted and who approved.
 */
export const stockMovementCount = z.object({
  id: z.uuid(),
  countedQuantity: z.number().int().nonnegative(),
  systemQuantity: z.number().int(),
  reasonCode: z.enum(STORED_STOCK_COUNT_REASONS).nullable(),
  reasonText: z.string().nullable(),
  countedBy: historyActor,
  approvedBy: historyActor.nullable(),
});

/**
 * One movement as a part's history lists it (#757). Quantity and value are
 * signed: a receipt is positive, its reversal negative. `unitPriceMinor` is
 * the receipt's price per unit (its value over its quantity, exact for a
 * receipt and its reversal). A receipt that was taken back keeps its row,
 * with `reversedByMovementId` set; the reversal row names it in
 * `reversesMovementId`. `unitPriceMinor` and `valueMinor` are null for a role
 * outside `STOCK_VALUE_ROLES` (#834).
 */
export const stockMovementListItem = z.object({
  id: z.uuid(),
  movementNumber: z.number().int().positive(),
  kind: z.enum(STOCK_MOVEMENT_KINDS),
  /**
   * Opening stock (owner decision 2026-12-15): a RECEIPT of parts that were
   * on the shelf at go-live, with a price and no supplier or invoice, or the
   * reversal of one. Shown as "Opening stock" / "Stock d'ouverture".
   */
  opening: z.boolean(),
  economicDate: z.iso.date(),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int().nullable(),
  valueMinor: z.number().int().nullable(),
  currency: z.string(),
  /**
   * The supplier picked from the list (receive-stock v2, ADR-0016), and on the
   * receipt's reversal. Null when the name was typed: it is never matched.
   */
  supplierId: z.uuid().nullable(),
  /** The supplier's name as the receipt recorded it; a later rename leaves it alone. */
  supplierName: z.string().nullable(),
  warrantyEndDate: z.iso.date().nullable(),
  flags: z.array(z.enum(STOCK_MOVEMENT_FLAGS)),
  reversesMovementId: z.uuid().nullable(),
  reversedByMovementId: z.uuid().nullable(),
  location: stockMovementLocation,
  /** An issue's or a return's vehicle; null for receipts and counts (#758). */
  asset: stockMovementAsset.nullable(),
  /** An issue's or a return's work order; null when the part went straight to the vehicle. */
  workOrder: stockMovementWorkOrder.nullable(),
  /**
   * On an issue: how many of it came back (the sum of its returns, a positive
   * count), so the net still out is `-quantity - returnedQuantity`. Null for
   * every other kind. A return names its issue in `reversesMovementId`.
   */
  returnedQuantity: z.number().int().nonnegative().nullable(),
  /**
   * On a receipt that came with a delivery: its purchase order. The order
   * counts those goods, so such a receipt is not reversed on its own.
   */
  purchaseOrder: z.object({ id: z.uuid(), orderNumber: z.number().int().positive() }).nullable(),
  /** On stock that left or entered with a transfer: its transfer order. */
  transferOrder: z.object({ id: z.uuid(), transferNumber: z.number().int().positive() }).nullable(),
  /**
   * On an adjustment in a part's history: the count it came from (#759).
   * Absent where a list does not join counts.
   */
  count: stockMovementCount.nullable().optional(),
  /** Who wrote the movement down, for the paper printed from it. Absent in an older answer. */
  recordedBy: historyActor.optional(),
});

/**
 * Which of a part's movements a history section lists: its receipts (and their
 * reversals), or its issues and returns (#758). Without it, every movement.
 */
export const STOCK_MOVEMENT_GROUPS = ["RECEIPTS", "ISSUES", "COUNTS"] as const;
export type StockMovementGroup = (typeof STOCK_MOVEMENT_GROUPS)[number];
export const STOCK_MOVEMENT_GROUP_KINDS = {
  RECEIPTS: ["RECEIPT", "RECEIPT_REVERSAL"],
  ISSUES: ["ISSUE", "RETURN"],
  COUNTS: ["ADJUSTMENT"],
} as const satisfies Record<StockMovementGroup, readonly (typeof STOCK_MOVEMENT_KINDS)[number][]>;

/** `GET /v1/inventory-items/:itemId/movements`: newest first, by date then number. */
export const stockMovementListQuery = listQuery({ group: z.enum(STOCK_MOVEMENT_GROUPS).optional() }, { defaultLimit: 50 });
export const stockMovementListResponse = listResponse(stockMovementListItem);

/**
 * The receipt's invoice in Money, as the receipt shows it. `amountMinor` is
 * null for a role outside `STOCK_VALUE_ROLES` (#834).
 */
export const stockMovementEntry = z.object({
  id: z.uuid(),
  entryNumber: z.string(),
  status: z.enum(["SUBMITTED", "POSTED", "REJECTED", "REVERSED"]),
  amountMinor: z.number().int().nullable(),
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
  /**
   * A receipt reversal's reason (reverse-entry's list), an adjustment's count
   * reason (#759), or `OPENING_STOCK` on an opening receipt, whose note is
   * `reasonText`.
   */
  reasonCode: z
    .union([cancellationReasonCode, z.enum(STORED_STOCK_COUNT_REASONS), z.literal(OPENING_STOCK_REASON)])
    .nullable(),
  reasonText: z.string().nullable(),
  entry: stockMovementEntry.nullable(),
  evidence: z.array(recordArtifact),
  createdAt: z.iso.datetime({ offset: true }),
});

/** One issue as a work order or a vehicle lists its parts from the store (#758). */
export const stockIssueListItem = stockMovementListItem.extend({
  item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
});

/**
 * `GET /v1/stock/issues?workOrderId=`: the parts issued to one work order
 * ("Pièces du magasin"), newest first, with what came back of each.
 */
export const stockIssueListQuery = z.object({ workOrderId: z.uuid() });
export const stockIssueListResponse = z.object({ items: z.array(stockIssueListItem) });

export type StockIssueListItem = z.infer<typeof stockIssueListItem>;
export type StockIssueListResponse = z.infer<typeof stockIssueListResponse>;
export type StockMovementCount = z.infer<typeof stockMovementCount>;
export type StockMovementAsset = z.infer<typeof stockMovementAsset>;
export type StockMovementWorkOrder = z.infer<typeof stockMovementWorkOrder>;
export type StockMovementListItem = z.infer<typeof stockMovementListItem>;
export type StockMovementListResponse = z.infer<typeof stockMovementListResponse>;
export type StockMovementListQuery = z.input<typeof stockMovementListQuery>;
export type StockMovementDetail = z.infer<typeof stockMovementDetail>;
export type StockMovementEntry = z.infer<typeof stockMovementEntry>;
