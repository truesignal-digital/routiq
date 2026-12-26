import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { TRANSFER_SETTLEMENT_OUTCOMES } from "../commands/transfer-order.js";
import { historyActor } from "./history.js";
import { listQuery, listResponse } from "./list.js";

/**
 * Where a transfer stands, computed by the server. `IN_TRANSIT`: dispatched,
 * with units neither confirmed nor settled. `COMPLETE`: no unit is in transit.
 */
export const TRANSFER_ORDER_STATUSES = [
  "WAITING_APPROVAL",
  "APPROVED",
  "IN_TRANSIT",
  "COMPLETE",
  "REJECTED",
  "CANCELLED",
] as const;
export type TransferOrderStatus = (typeof TRANSFER_ORDER_STATUSES)[number];

const timestamp = z.iso.datetime({ offset: true });
const count = z.number().int().nonnegative();

/** One end of a transfer: a branch and its store. */
export const transferEnd = z.object({
  branch: z.object({ id: z.uuid(), code: z.string(), name: z.string() }),
  store: z.object({ id: z.uuid(), name: z.string() }),
});

export const transferOrderListItem = z.object({
  id: z.uuid(),
  /** A plain number; the client writes it "BT-0042" or "TO-0042". */
  transferNumber: z.number().int().positive(),
  status: z.enum(TRANSFER_ORDER_STATUSES),
  source: transferEnd,
  destination: transferEnd,
  requester: historyActor,
  createdAt: timestamp,
  lineCount: z.number().int().positive(),
  /** Units of every line together: asked for, and still between the two stores. */
  requestedUnits: count,
  inTransitUnits: count,
  /** Units that left the source store; fewer than requested when it sent less. Null until the dispatch. */
  dispatchedUnits: count.nullable(),
  /** So a decision can send it as expectedVersion. */
  rowVersion: z.number().int().positive(),
});

const transferItem = z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) });

export const transferOrderLineView = z.object({
  lineKey: z.uuid(),
  lineNo: z.number().int().positive(),
  item: transferItem,
  requestedQuantity: z.number().int().positive(),
  /** Null until the dispatch. */
  dispatchedQuantity: count.nullable(),
  confirmedQuantity: count,
  settledQuantity: count,
  inTransitQuantity: count,
  /** What the source store holds now; null for a reader without the source branch. */
  sourceOnHand: z.number().int().nullable(),
  /**
   * What the source store can still give this transfer, other transfers' held
   * units left out: the most it can be approved for. Null once it is decided
   * against or dispatched, and for a reader without the source branch.
   */
  sourceAvailable: count.nullable(),
  /**
   * What the dispatched units are carried at. Null until the dispatch, for a
   * role outside `STOCK_VALUE_ROLES`, and for a reader without the source branch.
   */
  carriedValueMinor: count.nullable(),
});

const movedItem = z.object({
  lineKey: z.uuid(),
  item: transferItem,
  /** What left or entered the store. */
  quantity: count,
  /** What was counted above that, which moved no stock. */
  excessQuantity: count,
});

export const transferDispatchView = z.object({
  by: historyActor,
  at: timestamp,
  economicDate: z.iso.date(),
  lines: z.array(movedItem),
});

export const transferConfirmationView = z.object({
  id: z.uuid(),
  by: historyActor,
  at: timestamp,
  economicDate: z.iso.date(),
  lines: z.array(movedItem),
});

export const transferSettlementView = z.object({
  id: z.uuid(),
  by: historyActor,
  at: timestamp,
  economicDate: z.iso.date(),
  lineKey: z.uuid(),
  item: transferItem,
  outcome: z.enum(TRANSFER_SETTLEMENT_OUTCOMES),
  quantity: z.number().int().positive(),
  reason: z.string(),
});

export const transferOrderDetail = transferOrderListItem.extend({
  /** In the order they were typed. */
  lines: z.array(transferOrderLineView),
  decision: z
    .object({ approved: z.boolean(), by: historyActor, at: timestamp, note: z.string().nullable() })
    .nullable(),
  cancellation: z.object({ by: historyActor, at: timestamp, reason: z.string() }).nullable(),
  dispatch: transferDispatchView.nullable(),
  /** Newest first. */
  confirmations: z.array(transferConfirmationView),
  settlements: z.array(transferSettlementView),
});

/**
 * `GET /v1/transfer-orders?status=`: the transfers whose source or destination
 * branch the caller holds, newest first, keyset paged. `branchId` narrows to
 * the transfers with that branch at either end. `search` takes a transfer
 * number, with or without its prefix ("42", "BT-0042", "TO-0042"), or part of
 * either branch's name.
 */
export const transferOrderListQuery = listQuery(
  {
    status: z.enum(TRANSFER_ORDER_STATUSES).optional(),
    search: z.string().trim().max(160).optional(),
    branchId: z.uuid().optional(),
  },
  { defaultLimit: 50 },
);
export const transferOrderListResponse = listResponse(transferOrderListItem).extend({
  /**
   * Every open branch of the company, by name only: someone who holds one
   * branch asks another for stock, so has to be able to name it. `held` marks
   * the reader's own: a transfer needs at least one of them.
   */
  companyBranches: z.array(z.object({ code: z.string(), name: z.string(), held: z.boolean() })),
});

/**
 * `GET /v1/transfer-orders/availability?sourceBranchCode=&itemId=`: how many
 * units of one item a new transfer could take from a branch's store. Any
 * branch may be asked about, one item at a time: only this number crosses a
 * branch the reader does not hold, never its stock list or what it is worth.
 */
export const transferAvailabilityQuery = z.strictObject({
  sourceBranchCode: z.string().min(1).max(40),
  itemId: z.uuid(),
});
export const transferAvailability = z.object({ available: count });

export type TransferEnd = z.infer<typeof transferEnd>;
export type TransferOrderListItem = z.infer<typeof transferOrderListItem>;
export type TransferOrderLineView = z.infer<typeof transferOrderLineView>;
export type TransferDispatchView = z.infer<typeof transferDispatchView>;
export type TransferConfirmationView = z.infer<typeof transferConfirmationView>;
export type TransferSettlementView = z.infer<typeof transferSettlementView>;
export type TransferOrderDetail = z.infer<typeof transferOrderDetail>;
export type TransferOrderListQuery = z.input<typeof transferOrderListQuery>;
export type TransferAvailability = z.infer<typeof transferAvailability>;
export type TransferOrderListResponse = z.infer<typeof transferOrderListResponse>;
