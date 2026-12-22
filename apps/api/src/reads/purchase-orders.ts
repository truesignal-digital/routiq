import {
  purchaseOrderDetail,
  purchaseOrderListQuery,
  purchaseOrderListResponse,
  type HistoryActor,
  type ListSort,
  type PurchaseOrderListItem,
  type PurchaseOrderStatus,
  type Role,
} from "@routiq/contracts";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import {
  branches,
  inventoryItems,
  principals,
  purchaseOrderLines,
  purchaseOrderRevisions,
  purchaseOrders,
  stockLocations,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { decodeTimestampCursor, encodeKeysetCursor, microsecondKey } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { invalidRequest, notFound } from "./read-gate.js";

/** Whoever orders and decides. Finance joins with supplier invoices. */
export const PURCHASE_ORDER_READER_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

const requesters = alias(principals, "requesters");
const submitters = alias(principals, "submitters");
const deciders = alias(principals, "deciders");
const cancellers = alias(principals, "cancellers");

function inCallerBranches(auth: AuthContext): SQL {
  if (auth.branchScope === "ALL") return sql`true`;
  if (auth.branchScope.length === 0) return sql`false`;
  return inArray(purchaseOrders.branchId, [...auth.branchScope]);
}

function actor(principalId: string, displayName: string | null): HistoryActor {
  return { principalId, displayName, scope: "WORKSPACE" };
}

/** The status the list filters on and the rows carry come from the same two facts. */
const REVISION_STATE_OF: Record<Exclude<PurchaseOrderStatus, "CANCELLED">, "SUBMITTED" | "APPROVED" | "REJECTED"> = {
  WAITING_APPROVAL: "SUBMITTED",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
};

function statusIs(status: PurchaseOrderStatus): SQL {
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
  const byName = ilike(purchaseOrderRevisions.supplierName, `%${search.replace(/[\\%_]/g, "\\$&")}%`);
  return number === undefined ? byName : or(eq(purchaseOrders.orderNumber, Number(number)), byName)!;
}

function orderQuery(tx: TenantTx) {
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
      cancellerName: cancellers.displayName,
      lineCount: sql<number>`(
        select count(*)::int from ${purchaseOrderLines}
        where ${purchaseOrderLines.workspaceId} = ${purchaseOrders.workspaceId}
          and ${purchaseOrderLines.revisionId} = ${purchaseOrderRevisions.id}
      )`,
    })
    .from(purchaseOrders)
    .innerJoin(
      purchaseOrderRevisions,
      and(
        eq(purchaseOrderRevisions.workspaceId, purchaseOrders.workspaceId),
        eq(purchaseOrderRevisions.orderId, purchaseOrders.id),
        sql`${purchaseOrderRevisions.revisionNo} = (
          select max(latest.revision_no) from purchase_order_revisions latest
          where latest.workspace_id = ${purchaseOrders.workspaceId} and latest.order_id = ${purchaseOrders.id}
        )`,
      ),
    )
    .innerJoin(branches, and(eq(branches.workspaceId, purchaseOrders.workspaceId), eq(branches.id, purchaseOrders.branchId)))
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, purchaseOrders.workspaceId), eq(stockLocations.id, purchaseOrders.storeId)),
    )
    .leftJoin(requesters, eq(requesters.id, purchaseOrders.requesterPrincipalId))
    .leftJoin(submitters, eq(submitters.id, purchaseOrderRevisions.submittedByPrincipalId))
    .leftJoin(cancellers, eq(cancellers.id, purchaseOrders.cancelledByPrincipalId))
    .$dynamic();
}

type OrderRow = Awaited<ReturnType<typeof orderQuery>>[number];

function listItem(row: OrderRow): PurchaseOrderListItem {
  const { order, revision } = row;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: statusOf(order, revision.state),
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
const orderParams = z.object({ orderId: z.uuid() });

/**
 * `GET /v1/purchase-orders` and `GET /v1/purchase-orders/:orderId`: the orders
 * delivered to the stores of the caller's branches, under the prices the
 * supplier quoted. An order of another branch does not exist for the caller.
 */
export function registerPurchaseOrderReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/purchase-orders", module: "PURCHASING", roles: PURCHASE_ORDER_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = purchaseOrderListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, status, search } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeTimestampCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();

      return read(async (tx) => {
        const conditions: SQL[] = [eq(purchaseOrders.workspaceId, auth.workspaceId), inCallerBranches(auth)];
        if (status !== undefined) conditions.push(statusIs(status));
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
          .where(and(eq(purchaseOrders.workspaceId, auth.workspaceId), eq(purchaseOrders.id, orderId), inCallerBranches(auth)))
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

        return purchaseOrderDetail.parse({
          ...listItem(row),
          lines: lines.map(({ line, itemName, itemUnit }) => ({
            lineKey: line.lineKey,
            lineNo: line.lineNo,
            item: { id: line.itemId, name: itemName, unit: itemUnit },
            quantity: line.quantity,
            unitPriceMinor: Number(line.unitPriceMinor),
            totalMinor: Number(BigInt(line.quantity) * line.unitPriceMinor),
          })),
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
