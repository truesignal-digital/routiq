import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { PURCHASE_DECISION_KINDS, PURCHASE_REVISION_STATES } from "../commands/purchase-order.js";
import { PURCHASE_REFUSAL_REASONS } from "../commands/purchase-receipt.js";
import { historyActor } from "./history.js";
import { listQuery, listResponse } from "./list.js";

/**
 * Where an order stands, computed by the server from its latest revision and
 * its cancellation: it is never stored, so it cannot disagree with them.
 */
export const PURCHASE_ORDER_STATUSES = ["WAITING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

/** How much of an approved order is in the store, computed from its receipts. */
export const PURCHASE_DELIVERY_STATES = ["AWAITING", "PARTIAL", "COMPLETE"] as const;
export type PurchaseDeliveryState = (typeof PURCHASE_DELIVERY_STATES)[number];

const timestamp = z.iso.datetime({ offset: true });
const amountMinor = z.number().int().nonnegative();

export const purchaseOrderListItem = z.object({
  id: z.uuid(),
  /** A plain number; the client writes it "BC-0042" or "PO-0042". */
  orderNumber: z.number().int().positive(),
  status: z.enum(PURCHASE_ORDER_STATUSES),
  /** Null until the order is approved, and once it is cancelled. */
  delivery: z.enum(PURCHASE_DELIVERY_STATES).nullable(),
  /** The supplier of the latest revision, under the name it had when it was submitted. */
  supplier: z.object({ id: z.uuid(), name: z.string() }),
  branch: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  store: z.object({ id: z.uuid(), name: z.string() }),
  /** Who first asked for the order; a corrected version keeps them. */
  requester: historyActor,
  createdAt: timestamp,
  revisionId: z.uuid(),
  revisionNo: z.number().int().positive(),
  submittedBy: historyActor,
  submittedAt: timestamp,
  lineCount: z.number().int().positive(),
  totalMinor: amountMinor,
  currency: z.literal("XAF"),
  /** So a decision can send it as expectedVersion. */
  rowVersion: z.number().int().positive(),
});

export const purchaseOrderLineView = z.object({
  lineKey: z.uuid(),
  lineNo: z.number().int().positive(),
  item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
  quantity: z.number().int().positive(),
  unitPriceMinor: amountMinor,
  totalMinor: amountMinor,
  /** What went into the store on every delivery so far. */
  receivedQuantity: z.number().int().nonnegative(),
});

const deliveredItem = z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) });

/** One delivery against the order: what went into the store and what did not. */
export const purchaseDeliveryView = z.object({
  id: z.uuid(),
  economicDate: z.iso.date(),
  receivedBy: historyActor,
  receivedAt: timestamp,
  deliveryNoteNumber: z.string().nullable(),
  /** What the accepted goods entered the store at, in total. */
  valueMinor: amountMinor,
  accepted: z.array(
    z.object({ lineKey: z.uuid(), item: deliveredItem, quantity: z.number().int().positive(), movementId: z.uuid() }),
  ),
  refused: z.array(
    z.object({ item: deliveredItem, quantity: z.number().int().positive(), reason: z.enum(PURCHASE_REFUSAL_REASONS) }),
  ),
});

export const purchaseOrderRevisionView = z.object({
  id: z.uuid(),
  revisionNo: z.number().int().positive(),
  state: z.enum(PURCHASE_REVISION_STATES),
  supplierName: z.string(),
  totalMinor: amountMinor,
  submittedBy: historyActor,
  submittedAt: timestamp,
  decidedBy: historyActor.nullable(),
  decidedAt: timestamp.nullable(),
  decisionKind: z.enum(PURCHASE_DECISION_KINDS).nullable(),
  decisionNote: z.string().nullable(),
  rejectedReason: z.string().nullable(),
});

export const purchaseOrderDetail = purchaseOrderListItem.extend({
  /** The latest revision's lines, in the order they were typed. */
  lines: z.array(purchaseOrderLineView),
  /** Every version submitted, newest first. */
  revisions: z.array(purchaseOrderRevisionView),
  /** Every delivery recorded against the order, newest first. */
  deliveries: z.array(purchaseDeliveryView),
  cancellation: z.object({ by: historyActor, at: timestamp, reason: z.string() }).nullable(),
});

/**
 * `GET /v1/purchase-orders?status=&search=`: the orders delivered to the
 * stores of the caller's branches, newest first, keyset paged. `search` takes
 * an order number, with or without its prefix ("42", "BC-0042", "PO-0042"),
 * or part of the supplier's name. `branchId` narrows to one of their branches.
 */
export const purchaseOrderListQuery = listQuery(
  { status: z.enum(PURCHASE_ORDER_STATUSES).optional(), search: z.string().trim().max(160).optional(), branchId: z.uuid().optional() },
  { defaultLimit: 50 },
);
export const purchaseOrderListResponse = listResponse(purchaseOrderListItem);

/** A delivery and the order it came on. The order's own page holds its lines. */
export const purchaseDeliveryListItem = z.object({
  id: z.uuid(),
  order: z.object({ id: z.uuid(), orderNumber: z.number().int().positive() }),
  /** The supplier of the version that holds now, as on the order. */
  supplierName: z.string(),
  branch: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  economicDate: z.iso.date(),
  receivedBy: historyActor,
  receivedAt: timestamp,
  deliveryNoteNumber: z.string().nullable(),
});

/**
 * `GET /v1/purchase-orders/deliveries?search=&branchId=`: every delivery on
 * the orders the caller may read, newest first, keyset paged. `search` takes
 * an order number as the orders list does, part of the supplier's name, or
 * part of the delivery note's number.
 */
export const purchaseDeliveryListQuery = listQuery(
  { search: z.string().trim().max(160).optional(), branchId: z.uuid().optional() },
  { defaultLimit: 50 },
);
export const purchaseDeliveryListResponse = listResponse(purchaseDeliveryListItem);

/** What an item cost on the latest approved order to a supplier. */
export const purchaseLastPrice = z.object({
  itemId: z.uuid(),
  unitPriceMinor: amountMinor,
  /** When the approved version was sent for approval. */
  submittedAt: timestamp,
});

/**
 * `GET /v1/purchase-orders/last-prices?supplierId=`: one row per item on the
 * approved orders to that supplier the caller may read, keyset paged by item.
 * Waiting, rejected and cancelled orders do not count. When one order holds
 * the item twice, its first line counts.
 */
export const purchaseLastPriceListQuery = listQuery({ supplierId: z.uuid() }, { defaultLimit: 100 });
export const purchaseLastPriceListResponse = listResponse(purchaseLastPrice);

/** How much of an item is ordered and not in the store yet. */
export const purchaseExpectedItem = z.object({
  itemId: z.uuid(),
  /** Ordered minus received, over the orders below. */
  expectedQuantity: z.number().int().positive(),
  /** The part of `expectedQuantity` on orders nobody has approved yet: asked for, not ordered. */
  toApproveQuantity: z.number().int().nonnegative(),
  orderCount: z.number().int().positive(),
  /** The order, when only one still expects the item. */
  order: z.object({ id: z.uuid(), orderNumber: z.number().int().positive() }).nullable(),
});

/**
 * `GET /v1/purchase-orders/expected?branchId=`: one row per item still
 * expected on the orders the caller may read, keyset paged by item. An order
 * counts while it waits for approval, or is approved and not fully received;
 * rejected and cancelled orders do not.
 */
export const purchaseExpectedListQuery = listQuery({ branchId: z.uuid().optional() }, { defaultLimit: 100 });
export const purchaseExpectedListResponse = listResponse(purchaseExpectedItem);

export type PurchaseOrderListItem = z.infer<typeof purchaseOrderListItem>;
export type PurchaseOrderLineView = z.infer<typeof purchaseOrderLineView>;
export type PurchaseDeliveryView = z.infer<typeof purchaseDeliveryView>;
export type PurchaseOrderRevisionView = z.infer<typeof purchaseOrderRevisionView>;
export type PurchaseOrderDetail = z.infer<typeof purchaseOrderDetail>;
export type PurchaseOrderListQuery = z.input<typeof purchaseOrderListQuery>;
export type PurchaseOrderListResponse = z.infer<typeof purchaseOrderListResponse>;
export type PurchaseDeliveryListItem = z.infer<typeof purchaseDeliveryListItem>;
export type PurchaseDeliveryListResponse = z.infer<typeof purchaseDeliveryListResponse>;
export type PurchaseLastPrice = z.infer<typeof purchaseLastPrice>;
export type PurchaseLastPriceListResponse = z.infer<typeof purchaseLastPriceListResponse>;
export type PurchaseExpectedItem = z.infer<typeof purchaseExpectedItem>;
export type PurchaseExpectedListResponse = z.infer<typeof purchaseExpectedListResponse>;
