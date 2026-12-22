import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { PURCHASE_DECISION_KINDS, PURCHASE_REVISION_STATES } from "../commands/purchase-order.js";
import { historyActor } from "./history.js";
import { listQuery, listResponse } from "./list.js";

/**
 * Where an order stands, computed by the server from its latest revision and
 * its cancellation: it is never stored, so it cannot disagree with them.
 */
export const PURCHASE_ORDER_STATUSES = ["WAITING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

const timestamp = z.iso.datetime({ offset: true });
const amountMinor = z.number().int().nonnegative();

export const purchaseOrderListItem = z.object({
  id: z.uuid(),
  /** A plain number; the client writes it "BC-0042" or "PO-0042". */
  orderNumber: z.number().int().positive(),
  status: z.enum(PURCHASE_ORDER_STATUSES),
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
  cancellation: z.object({ by: historyActor, at: timestamp, reason: z.string() }).nullable(),
});

/**
 * `GET /v1/purchase-orders?status=&search=`: the orders delivered to the
 * stores of the caller's branches, newest first, keyset paged. `search` takes
 * an order number, with or without its prefix ("42", "BC-0042", "PO-0042"),
 * or part of the supplier's name.
 */
export const purchaseOrderListQuery = listQuery(
  { status: z.enum(PURCHASE_ORDER_STATUSES).optional(), search: z.string().trim().max(160).optional() },
  { defaultLimit: 50 },
);
export const purchaseOrderListResponse = listResponse(purchaseOrderListItem);

export type PurchaseOrderListItem = z.infer<typeof purchaseOrderListItem>;
export type PurchaseOrderLineView = z.infer<typeof purchaseOrderLineView>;
export type PurchaseOrderRevisionView = z.infer<typeof purchaseOrderRevisionView>;
export type PurchaseOrderDetail = z.infer<typeof purchaseOrderDetail>;
export type PurchaseOrderListQuery = z.input<typeof purchaseOrderListQuery>;
export type PurchaseOrderListResponse = z.infer<typeof purchaseOrderListResponse>;
