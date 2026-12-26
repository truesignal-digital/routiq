import {
  purchaseDeliveryListQuery,
  purchaseDeliveryListResponse,
  purchaseExpectedListQuery,
  purchaseExpectedListResponse,
  purchaseLastPriceListQuery,
  purchaseLastPriceListResponse,
  purchaseOrderDetail,
  purchaseOrderListQuery,
  purchaseOrderListResponse,
  type HistoryActor,
  type ListSort,
  type PurchaseDeliveryState,
  type PurchaseDeliveryView,
  type PurchaseOrderListItem,
  type PurchaseOrderStatus,
  type Role,
} from "@routiq/contracts";
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import {
  branches,
  inventoryItems,
  principals,
  purchaseOrderLines,
  purchaseOrderRevisions,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceiptRefusals,
  purchaseReceipts,
  stockLocations,
  stockMovements,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { decodeKeysetCursor, decodeTimestampCursor, encodeKeysetCursor, microsecondKey } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { likePattern } from "./like-pattern.js";
import { invalidRequest, notFound } from "./read-gate.js";
import { branchInScope } from "./stock-scope.js";

/** Whoever orders and decides. Finance joins with supplier invoices. */
export const PURCHASE_ORDER_READER_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

const requesters = alias(principals, "requesters");
const submitters = alias(principals, "submitters");
const deciders = alias(principals, "deciders");
const cancellers = alias(principals, "cancellers");
const receivers = alias(principals, "receivers");

function actor(principalId: string, displayName: string | null): HistoryActor {
  return { principalId, displayName, scope: "WORKSPACE" };
}

/** The status the list filters on and the rows carry come from the same two facts. */
const REVISION_STATE_OF: Record<Exclude<PurchaseOrderStatus, "CANCELLED">, "SUBMITTED" | "APPROVED" | "REJECTED"> = {
  WAITING_APPROVAL: "SUBMITTED",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
};

function orderStatusSql(status: PurchaseOrderStatus): SQL {
  if (status === "CANCELLED") return isNotNull(purchaseOrders.cancelledAt);
  return and(isNull(purchaseOrders.cancelledAt), eq(purchaseOrderRevisions.state, REVISION_STATE_OF[status]))!;
}

function statusOf(order: { cancelledAt: Date | null }, state: string): PurchaseOrderStatus {
  if (order.cancelledAt !== null) return "CANCELLED";
  if (state === "SUBMITTED") return "WAITING_APPROVAL";
  return state === "REJECTED" ? "REJECTED" : "APPROVED";
}

/** "42", "BC-0042" and "PO-0042" name an order; anything else is a supplier's name. */
function matches(search: string): SQL {
  const number = /^(?:(?:BC|PO)-?)?0*(\d{1,9})$/i.exec(search)?.[1];
  const byName = ilike(purchaseOrderRevisions.supplierName, likePattern(search));
  return number === undefined ? byName : or(eq(purchaseOrders.orderNumber, Number(number)), byName)!;
}

/** What went into the store on every delivery so far. */
const acceptedUnitsSql = sql<number>`(
  select coalesce(sum(${purchaseReceiptLines.acceptedQty}), 0)::int from ${purchaseReceiptLines}
  join ${purchaseReceipts}
    on ${purchaseReceipts.workspaceId} = ${purchaseReceiptLines.workspaceId}
    and ${purchaseReceipts.id} = ${purchaseReceiptLines.receiptId}
  where ${purchaseReceipts.workspaceId} = ${purchaseOrders.workspaceId}
    and ${purchaseReceipts.orderId} = ${purchaseOrders.id}
)`;

const orderedUnitsSql = sql<number>`(
  select coalesce(sum(${purchaseOrderLines.quantity}), 0)::int from ${purchaseOrderLines}
  where ${purchaseOrderLines.workspaceId} = ${purchaseOrders.workspaceId}
    and ${purchaseOrderLines.revisionId} = ${purchaseOrderRevisions.id}
)`;

/**
 * Not finished: waiting for a decision, rejected and still correctable, or
 * approved with goods still to come. No line is ever accepted above what it
 * orders, so the two sums are equal only when every line is complete.
 */
export const openOrderSql = sql`(
  ${purchaseOrders.cancelledAt} is null
  and (${purchaseOrderRevisions.state} <> 'APPROVED' or ${acceptedUnitsSql} < ${orderedUnitsSql})
)`;

/** Joins an order to the version that holds now. */
const latestRevision = and(
  eq(purchaseOrderRevisions.workspaceId, purchaseOrders.workspaceId),
  eq(purchaseOrderRevisions.orderId, purchaseOrders.id),
  sql`${purchaseOrderRevisions.revisionNo} = (
    select max(latest.revision_no) from purchase_order_revisions latest
    where latest.workspace_id = ${purchaseOrders.workspaceId} and latest.order_id = ${purchaseOrders.id}
  )`,
);

/** What an order line still expects: a line keeps its key across versions and deliveries. */
const expectedQuantitySql = sql<number>`(${purchaseOrderLines.quantity} - (
  select coalesce(sum(${purchaseReceiptLines.acceptedQty}), 0) from ${purchaseReceiptLines}
  join ${purchaseReceipts}
    on ${purchaseReceipts.workspaceId} = ${purchaseReceiptLines.workspaceId}
    and ${purchaseReceipts.id} = ${purchaseReceiptLines.receiptId}
  where ${purchaseReceipts.workspaceId} = ${purchaseOrders.workspaceId}
    and ${purchaseReceipts.orderId} = ${purchaseOrders.id}
    and ${purchaseReceiptLines.lineKey} = ${purchaseOrderLines.lineKey}
))`;

export function orderQuery(tx: TenantTx) {
  return tx
    .select({
      order: purchaseOrders,
      revision: purchaseOrderRevisions,
      cursorKey: microsecondKey(purchaseOrders.createdAt),
      branchCode: branches.code,
      branchName: branches.name,
      storeName: stockLocations.name,
      requesterName: requesters.displayName,
      submitterName: submitters.displayName,
      deciderName: deciders.displayName,
      cancellerName: cancellers.displayName,
      lineCount: sql<number>`(
        select count(*)::int from ${purchaseOrderLines}
        where ${purchaseOrderLines.workspaceId} = ${purchaseOrders.workspaceId}
          and ${purchaseOrderLines.revisionId} = ${purchaseOrderRevisions.id}
      )`,
      orderedUnits: orderedUnitsSql,
      acceptedUnits: acceptedUnitsSql,
    })
    .from(purchaseOrders)
    .innerJoin(purchaseOrderRevisions, latestRevision)
    .innerJoin(branches, and(eq(branches.workspaceId, purchaseOrders.workspaceId), eq(branches.id, purchaseOrders.branchId)))
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, purchaseOrders.workspaceId), eq(stockLocations.id, purchaseOrders.storeId)),
    )
    .leftJoin(requesters, eq(requesters.id, purchaseOrders.requesterPrincipalId))
    .leftJoin(submitters, eq(submitters.id, purchaseOrderRevisions.submittedByPrincipalId))
    .leftJoin(deciders, eq(deciders.id, purchaseOrderRevisions.decidedByPrincipalId))
    .leftJoin(cancellers, eq(cancellers.id, purchaseOrders.cancelledByPrincipalId))
    .$dynamic();
}

type OrderRow = Awaited<ReturnType<typeof orderQuery>>[number];

function deliveryOf(status: PurchaseOrderStatus, row: OrderRow): PurchaseDeliveryState | null {
  if (status !== "APPROVED") return null;
  if (row.acceptedUnits === 0) return "AWAITING";
  return row.acceptedUnits < row.orderedUnits ? "PARTIAL" : "COMPLETE";
}

/** Every delivery against the order, newest first, with what the store took and what it did not. */
async function deliveriesOf(tx: TenantTx, workspaceId: string, orderId: string): Promise<PurchaseDeliveryView[]> {
  const receipts = await tx
    .select({ receipt: purchaseReceipts, receiverName: receivers.displayName })
    .from(purchaseReceipts)
    .leftJoin(receivers, eq(receivers.id, purchaseReceipts.receivedByPrincipalId))
    .where(and(eq(purchaseReceipts.workspaceId, workspaceId), eq(purchaseReceipts.orderId, orderId)))
    .orderBy(desc(purchaseReceipts.createdAt), desc(purchaseReceipts.id));
  if (receipts.length === 0) return [];
  const receiptIds = receipts.map(({ receipt }) => receipt.id);
  const item = { id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit };
  const accepted = await tx
    .select({
      receiptId: purchaseReceiptLines.receiptId,
      lineKey: purchaseReceiptLines.lineKey,
      quantity: purchaseReceiptLines.acceptedQty,
      movementId: stockMovements.id,
      valueMinor: stockMovements.valueMinor,
      item,
    })
    .from(purchaseReceiptLines)
    .innerJoin(
      stockMovements,
      and(
        eq(stockMovements.workspaceId, purchaseReceiptLines.workspaceId),
        eq(stockMovements.purchaseReceiptLineId, purchaseReceiptLines.id),
      ),
    )
    .innerJoin(
      inventoryItems,
      and(eq(inventoryItems.workspaceId, stockMovements.workspaceId), eq(inventoryItems.id, stockMovements.itemId)),
    )
    .where(and(eq(purchaseReceiptLines.workspaceId, workspaceId), inArray(purchaseReceiptLines.receiptId, receiptIds)))
    .orderBy(asc(stockMovements.movementNumber));
  const refused = await tx
    .select({
      receiptId: purchaseReceiptRefusals.receiptId,
      quantity: purchaseReceiptRefusals.quantity,
      reason: purchaseReceiptRefusals.reason,
      item,
    })
    .from(purchaseReceiptRefusals)
    .innerJoin(
      inventoryItems,
      and(
        eq(inventoryItems.workspaceId, purchaseReceiptRefusals.workspaceId),
        eq(inventoryItems.id, purchaseReceiptRefusals.itemId),
      ),
    )
    .where(
      and(eq(purchaseReceiptRefusals.workspaceId, workspaceId), inArray(purchaseReceiptRefusals.receiptId, receiptIds)),
    )
    .orderBy(asc(purchaseReceiptRefusals.lineNo));

  return receipts.map(({ receipt, receiverName }) => {
    const taken = accepted.filter((line) => line.receiptId === receipt.id);
    return {
      id: receipt.id,
      economicDate: receipt.economicDate,
      receivedBy: actor(receipt.receivedByPrincipalId, receiverName),
      receivedAt: receipt.createdAt.toISOString(),
      deliveryNoteNumber: receipt.deliveryNoteNumber,
      valueMinor: Number(taken.reduce((sum, line) => sum + line.valueMinor, 0n)),
      accepted: taken.map((line) => ({
        lineKey: line.lineKey,
        item: line.item,
        quantity: line.quantity,
        movementId: line.movementId,
      })),
      refused: refused
        .filter((line) => line.receiptId === receipt.id)
        .map((line) => ({ item: line.item, quantity: line.quantity, reason: line.reason })),
    };
  });
}

export function listItem(row: OrderRow): PurchaseOrderListItem {
  const { order, revision } = row;
  const status = statusOf(order, revision.state);
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status,
    delivery: deliveryOf(status, row),
    supplier: { id: revision.partyId, name: revision.supplierName },
    branch: { id: order.branchId, code: row.branchCode, name: row.branchName },
    store: { id: order.storeId, name: row.storeName },
    requester: actor(order.requesterPrincipalId, row.requesterName),
    createdAt: order.createdAt.toISOString(),
    revisionId: revision.id,
    revisionNo: revision.revisionNo,
    submittedBy: actor(revision.submittedByPrincipalId, row.submitterName),
    submittedAt: revision.createdAt.toISOString(),
    lineCount: row.lineCount,
    totalMinor: Number(revision.totalMinor),
    currency: "XAF",
    rowVersion: order.rowVersion,
  };
}

const NEWEST_FIRST: ListSort<"createdAt"> = { field: "createdAt", direction: "desc" };
const BY_ITEM: ListSort<"itemId"> = { field: "itemId", direction: "asc" };
const orderParams = z.object({ orderId: z.uuid() });

/**
 * `GET /v1/purchase-orders`, `GET /v1/purchase-orders/deliveries`, `GET /v1/purchase-orders/last-prices`,
 * `GET /v1/purchase-orders/expected` and `GET /v1/purchase-orders/:orderId`: the orders delivered to the stores of the
 * caller's branches, under the prices the supplier quoted. An order of another
 * branch does not exist for the caller, and neither does its price.
 */
export function registerPurchaseOrderReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/purchase-orders", module: "PURCHASING", roles: PURCHASE_ORDER_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = purchaseOrderListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, status, search, branchId } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeTimestampCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();

      return read(async (tx) => {
        const conditions: SQL[] = [eq(purchaseOrders.workspaceId, auth.workspaceId), branchInScope(purchaseOrders.branchId, auth, branchId)];
        if (status !== undefined) conditions.push(orderStatusSql(status));
        if (search !== undefined && search !== "") conditions.push(matches(search));
        if (decoded !== undefined) {
          conditions.push(
            sql`(${purchaseOrders.createdAt}, ${purchaseOrders.id}) < (${decoded.value}::timestamptz, ${decoded.id}::uuid)`,
          );
        }
        const rows = await orderQuery(tx)
          .where(and(...conditions))
          .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return purchaseOrderListResponse.parse({
          items: page.map(listItem),
          nextCursor:
            rows.length > limit && last !== undefined
              ? encodeKeysetCursor(NEWEST_FIRST, last.cursorKey, last.order.id)
              : null,
        });
      });
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/purchase-orders/deliveries",
      module: "PURCHASING",
      roles: PURCHASE_ORDER_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const parsed = purchaseDeliveryListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, search, branchId } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeTimestampCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();

      return read(async (tx) => {
        const rows = await tx
          .select({
            receipt: purchaseReceipts,
            cursorKey: microsecondKey(purchaseReceipts.createdAt),
            orderNumber: purchaseOrders.orderNumber,
            supplierName: purchaseOrderRevisions.supplierName,
            branch: { id: branches.id, code: branches.code, name: branches.name },
            receiverName: receivers.displayName,
          })
          .from(purchaseReceipts)
          .innerJoin(
            purchaseOrders,
            and(eq(purchaseOrders.workspaceId, purchaseReceipts.workspaceId), eq(purchaseOrders.id, purchaseReceipts.orderId)),
          )
          .innerJoin(purchaseOrderRevisions, latestRevision)
          .innerJoin(branches, and(eq(branches.workspaceId, purchaseOrders.workspaceId), eq(branches.id, purchaseOrders.branchId)))
          .leftJoin(receivers, eq(receivers.id, purchaseReceipts.receivedByPrincipalId))
          .where(
            and(
              eq(purchaseReceipts.workspaceId, auth.workspaceId),
              branchInScope(purchaseOrders.branchId, auth, branchId),
              search === undefined || search === ""
                ? undefined
                : or(matches(search), ilike(purchaseReceipts.deliveryNoteNumber, likePattern(search))),
              decoded === undefined
                ? undefined
                : sql`(${purchaseReceipts.createdAt}, ${purchaseReceipts.id}) < (${decoded.value}::timestamptz, ${decoded.id}::uuid)`,
            ),
          )
          .orderBy(desc(purchaseReceipts.createdAt), desc(purchaseReceipts.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return purchaseDeliveryListResponse.parse({
          items: page.map(({ receipt, orderNumber, supplierName, branch, receiverName }) => ({
            id: receipt.id,
            order: { id: receipt.orderId, orderNumber },
            supplierName,
            branch,
            economicDate: receipt.economicDate,
            receivedBy: actor(receipt.receivedByPrincipalId, receiverName),
            receivedAt: receipt.createdAt.toISOString(),
            deliveryNoteNumber: receipt.deliveryNoteNumber,
          })),
          nextCursor:
            rows.length > limit && last !== undefined
              ? encodeKeysetCursor(NEWEST_FIRST, last.cursorKey, last.receipt.id)
              : null,
        });
      });
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/purchase-orders/last-prices",
      module: "PURCHASING",
      roles: PURCHASE_ORDER_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const parsed = purchaseLastPriceListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, supplierId } = parsed.data;
      const after = cursor === undefined ? undefined : decodeKeysetCursor(cursor, BY_ITEM);
      if (cursor !== undefined && after === undefined) throw invalidRequest();

      return read(async (tx) => {
        const rows = await tx
          .selectDistinctOn([purchaseOrderLines.itemId], {
            itemId: purchaseOrderLines.itemId,
            unitPriceMinor: purchaseOrderLines.unitPriceMinor,
            submittedAt: purchaseOrderRevisions.createdAt,
          })
          .from(purchaseOrders)
          .innerJoin(
            purchaseOrderRevisions,
            and(
              eq(purchaseOrderRevisions.workspaceId, purchaseOrders.workspaceId),
              eq(purchaseOrderRevisions.orderId, purchaseOrders.id),
            ),
          )
          .innerJoin(
            purchaseOrderLines,
            and(
              eq(purchaseOrderLines.workspaceId, purchaseOrders.workspaceId),
              eq(purchaseOrderLines.revisionId, purchaseOrderRevisions.id),
            ),
          )
          .where(
            and(
              eq(purchaseOrders.workspaceId, auth.workspaceId),
              branchInScope(purchaseOrders.branchId, auth),
              orderStatusSql("APPROVED"),
              eq(purchaseOrderRevisions.partyId, supplierId),
              after === undefined ? undefined : gt(purchaseOrderLines.itemId, after.id),
            ),
          )
          .orderBy(
            asc(purchaseOrderLines.itemId),
            desc(purchaseOrderRevisions.createdAt),
            desc(purchaseOrders.orderNumber),
            asc(purchaseOrderLines.lineNo),
          )
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return purchaseLastPriceListResponse.parse({
          items: page.map((row) => ({
            itemId: row.itemId,
            unitPriceMinor: Number(row.unitPriceMinor),
            submittedAt: row.submittedAt.toISOString(),
          })),
          nextCursor: rows.length > limit && last !== undefined ? encodeKeysetCursor(BY_ITEM, null, last.itemId) : null,
        });
      });
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/purchase-orders/expected",
      module: "PURCHASING",
      roles: PURCHASE_ORDER_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const parsed = purchaseExpectedListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, branchId } = parsed.data;
      const after = cursor === undefined ? undefined : decodeKeysetCursor(cursor, BY_ITEM);
      if (cursor !== undefined && after === undefined) throw invalidRequest();

      return read(async (tx) => {
        const rows = await tx
          .select({
            itemId: purchaseOrderLines.itemId,
            expectedQuantity: sql<number>`sum(${expectedQuantitySql})::int`,
            toApproveQuantity: sql<number>`coalesce(sum(${expectedQuantitySql}) filter (where ${orderStatusSql("WAITING_APPROVAL")}), 0)::int`,
            orderCount: sql<number>`count(distinct ${purchaseOrders.id})::int`,
            orderId: sql<string>`min(${purchaseOrders.id}::text)`,
            orderNumber: sql<number>`min(${purchaseOrders.orderNumber})::int`,
          })
          .from(purchaseOrders)
          .innerJoin(purchaseOrderRevisions, latestRevision)
          .innerJoin(
            purchaseOrderLines,
            and(
              eq(purchaseOrderLines.workspaceId, purchaseOrders.workspaceId),
              eq(purchaseOrderLines.revisionId, purchaseOrderRevisions.id),
            ),
          )
          .where(
            and(
              eq(purchaseOrders.workspaceId, auth.workspaceId),
              branchInScope(purchaseOrders.branchId, auth, branchId),
              or(orderStatusSql("WAITING_APPROVAL"), orderStatusSql("APPROVED")),
              sql`${expectedQuantitySql} > 0`,
              after === undefined ? undefined : gt(purchaseOrderLines.itemId, after.id),
            ),
          )
          .groupBy(purchaseOrderLines.itemId)
          .orderBy(asc(purchaseOrderLines.itemId))
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return purchaseExpectedListResponse.parse({
          items: page.map(({ orderId, orderNumber, ...row }) => ({
            ...row,
            order: row.orderCount === 1 ? { id: orderId, orderNumber } : null,
          })),
          nextCursor: rows.length > limit && last !== undefined ? encodeKeysetCursor(BY_ITEM, null, last.itemId) : null,
        });
      });
    },
  );

  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/purchase-orders/:orderId",
      module: "PURCHASING",
      roles: PURCHASE_ORDER_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const params = orderParams.safeParse(req.params);
      if (!params.success) throw notFound();
      const { orderId } = params.data;

      return read(async (tx) => {
        const [row] = await orderQuery(tx)
          .where(and(eq(purchaseOrders.workspaceId, auth.workspaceId), eq(purchaseOrders.id, orderId), branchInScope(purchaseOrders.branchId, auth)))
          .limit(1);
        if (row === undefined) throw notFound();
        const { order } = row;

        const lines = await tx
          .select({ line: purchaseOrderLines, itemName: inventoryItems.name, itemUnit: inventoryItems.unit })
          .from(purchaseOrderLines)
          .innerJoin(
            inventoryItems,
            and(eq(inventoryItems.workspaceId, purchaseOrderLines.workspaceId), eq(inventoryItems.id, purchaseOrderLines.itemId)),
          )
          .where(and(eq(purchaseOrderLines.workspaceId, auth.workspaceId), eq(purchaseOrderLines.revisionId, row.revision.id)))
          .orderBy(asc(purchaseOrderLines.lineNo));
        const revisions = await tx
          .select({ revision: purchaseOrderRevisions, submitterName: submitters.displayName, deciderName: deciders.displayName })
          .from(purchaseOrderRevisions)
          .leftJoin(submitters, eq(submitters.id, purchaseOrderRevisions.submittedByPrincipalId))
          .leftJoin(deciders, eq(deciders.id, purchaseOrderRevisions.decidedByPrincipalId))
          .where(and(eq(purchaseOrderRevisions.workspaceId, auth.workspaceId), eq(purchaseOrderRevisions.orderId, order.id)))
          .orderBy(desc(purchaseOrderRevisions.revisionNo));

        const deliveries = await deliveriesOf(tx, auth.workspaceId, order.id);
        const received = new Map<string, number>();
        for (const { lineKey, quantity } of deliveries.flatMap((delivery) => delivery.accepted)) {
          received.set(lineKey, (received.get(lineKey) ?? 0) + quantity);
        }

        return purchaseOrderDetail.parse({
          ...listItem(row),
          lines: lines.map(({ line, itemName, itemUnit }) => ({
            lineKey: line.lineKey,
            lineNo: line.lineNo,
            item: { id: line.itemId, name: itemName, unit: itemUnit },
            quantity: line.quantity,
            unitPriceMinor: Number(line.unitPriceMinor),
            totalMinor: Number(BigInt(line.quantity) * line.unitPriceMinor),
            receivedQuantity: received.get(line.lineKey) ?? 0,
          })),
          deliveries,
          revisions: revisions.map(({ revision, submitterName, deciderName }) => ({
            id: revision.id,
            revisionNo: revision.revisionNo,
            state: revision.state,
            supplierName: revision.supplierName,
            totalMinor: Number(revision.totalMinor),
            submittedBy: actor(revision.submittedByPrincipalId, submitterName),
            submittedAt: revision.createdAt.toISOString(),
            decidedBy: revision.decidedByPrincipalId === null ? null : actor(revision.decidedByPrincipalId, deciderName),
            decidedAt: revision.decidedAt?.toISOString() ?? null,
            decisionKind: revision.decisionKind,
            decisionNote: revision.decisionNote,
            rejectedReason: revision.rejectedReason,
          })),
          cancellation:
            order.cancelledAt === null || order.cancelledByPrincipalId === null || order.cancelReason === null
              ? null
              : {
                  by: actor(order.cancelledByPrincipalId, row.cancellerName),
                  at: order.cancelledAt.toISOString(),
                  reason: order.cancelReason,
                },
        });
      });
    },
  );
}
