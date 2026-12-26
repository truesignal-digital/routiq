import {
  stockCountListQuery,
  stockCountListResponse,
  type HistoryActor,
  type ListSort,
  type Role,
  type StockMovementCount,
} from "@routiq/contracts";
import { and, eq, inArray, not, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { branches, inventoryItems, principals, stockBuckets, stockCounts, stockLocations } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { decodeTimestampCursor, encodeKeysetCursor, microsecondKey } from "./cursor.js";
import { defineRead } from "./define-read.js";
import { invalidRequest } from "./read-gate.js";
import { storeInScope } from "./stock-scope.js";

/**
 * Who reads counts (docs/specs/stock.md, Reads): the Administrateur and the
 * Technicien, who count, and Direction, who decides an Administrateur's own
 * count (Proposed 3). Finance reads the store's value, not its counts.
 */
export const STOCK_COUNT_READER_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN"];

const counters = alias(principals, "counters");
const deciders = alias(principals, "deciders");

/**
 * Owner decision (#843, 2026-12-17): a waiting count is stale when the store
 * balance it was counted against has moved since (even by moves that net to
 * zero), or when that
 * cannot be checked because the count kept no balance version (made before
 * migration 0060) or the balance row is missing. approve-stock-count refuses
 * a stale count with STOCK_COUNT_STALE, and this read's `stale` flag uses the
 * same test, so the dialog and the server agree.
 */
export function isStockCountStale(recordedBucketVersion: number | null, currentBucketVersion: number | null): boolean {
  return recordedBucketVersion === null || currentBucketVersion === null || recordedBucketVersion !== currentBucketVersion;
}

/** `isStockCountStale` as a filter, so a page of counts to approve holds only those. Never null. */
const staleCountSql: SQL = sql`(${stockCounts.status} = 'SUBMITTED' and (${stockCounts.bucketRowVersion} is null or ${stockCounts.bucketRowVersion} is distinct from ${stockBuckets.rowVersion}))`;

function actor(principalId: string | null, displayName: string | null): HistoryActor {
  return { principalId, displayName, scope: "WORKSPACE" };
}

const NEWEST_FIRST: ListSort<"countedAt"> = { field: "countedAt", direction: "desc" };

/**
 * `GET /v1/stock/counts?status=&stale=&itemId=&countId=&branchId=` (#759): the counts of the stores in
 * the caller's branches, newest first. "Counts waiting" is `status=SUBMITTED`;
 * each row carries the store's quantity now beside the one at count time, and
 * (#843, owner decision 2026-12-17) a `stale` flag that says whether approval would be refused
 * because the store moved since the count; `stale=` filters on that flag.
 */
export function registerStockCountReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/stock/counts", module: "INVENTORY", roles: STOCK_COUNT_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = stockCountListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { cursor, limit, status, stale, itemId, countId, branchId } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeTimestampCursor(cursor, NEWEST_FIRST);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();

      return read(async (tx) => {
        const conditions: SQL[] = [eq(stockCounts.workspaceId, auth.workspaceId), storeInScope(auth, branchId)];
        if (status !== undefined) conditions.push(eq(stockCounts.status, status));
        if (stale !== undefined) conditions.push(stale === "true" ? staleCountSql : not(staleCountSql));
        if (itemId !== undefined) conditions.push(eq(stockCounts.itemId, itemId));
        if (countId !== undefined) conditions.push(eq(stockCounts.id, countId));
        if (decoded !== undefined) {
          conditions.push(
            sql`(${stockCounts.createdAt}, ${stockCounts.id}) < (${decoded.value}::timestamptz, ${decoded.id}::uuid)`,
          );
        }
        const rows = await tx
          .select({
            count: stockCounts,
            cursorKey: microsecondKey(stockCounts.createdAt),
            itemName: inventoryItems.name,
            itemUnit: inventoryItems.unit,
            locationName: stockLocations.name,
            branchId: stockLocations.branchId,
            branchCode: branches.code,
            onHand: stockBuckets.qtyOnHand,
            bucketRowVersion: stockBuckets.rowVersion,
            counterName: counters.displayName,
            deciderName: deciders.displayName,
          })
          .from(stockCounts)
          .innerJoin(
            inventoryItems,
            and(eq(inventoryItems.workspaceId, stockCounts.workspaceId), eq(inventoryItems.id, stockCounts.itemId)),
          )
          .innerJoin(
            stockLocations,
            and(eq(stockLocations.workspaceId, stockCounts.workspaceId), eq(stockLocations.id, stockCounts.locationId)),
          )
          .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
          .leftJoin(
            stockBuckets,
            and(
              eq(stockBuckets.workspaceId, stockCounts.workspaceId),
              eq(stockBuckets.itemId, stockCounts.itemId),
              eq(stockBuckets.locationId, stockCounts.locationId),
            ),
          )
          .leftJoin(counters, eq(counters.id, stockCounts.countedByPrincipalId))
          .leftJoin(deciders, eq(deciders.id, stockCounts.decidedByPrincipalId))
          .where(and(...conditions))
          .orderBy(sql`${stockCounts.createdAt} desc`, sql`${stockCounts.id} desc`)
          .limit(limit + 1);

        const page = rows.slice(0, limit);
        const last = page.at(-1);
        const nextCursor =
          rows.length > limit && last !== undefined ? encodeKeysetCursor(NEWEST_FIRST, last.cursorKey, last.count.id) : null;
        return stockCountListResponse.parse({
          items: page.map((row) => {
            const { count } = row;
            return {
              id: count.id,
              status: count.status,
              item: { id: count.itemId, name: row.itemName, unit: row.itemUnit },
              location: { id: count.locationId, name: row.locationName, branchId: row.branchId, branchCode: row.branchCode },
              countedQuantity: count.countedQuantity,
              systemQuantity: count.systemQuantity,
              differenceQuantity: count.countedQuantity - count.systemQuantity,
              onHandQuantity: Number(row.onHand ?? 0n),
              // Decided counts are never stale: there is nothing left to approve.
              stale: count.status === "SUBMITTED" && isStockCountStale(count.bucketRowVersion, row.bucketRowVersion),
              reasonCode: count.reasonCode,
              reasonText: count.reasonText,
              countedBy: actor(count.countedByPrincipalId, row.counterName),
              countedByRole: count.countedByRole,
              countedAt: count.createdAt.toISOString(),
              decidedBy:
                count.decidedByPrincipalId === null ? null : actor(count.decidedByPrincipalId, row.deciderName),
              decidedAt: count.decidedAt?.toISOString() ?? null,
              decisionNote: count.decisionNote,
              rejectedReason: count.rejectedReason,
              adjustmentMovementId: count.adjustmentMovementId,
              rowVersion: count.rowVersion,
            };
          }),
          nextCursor,
        });
      });
    },
  );
}

/**
 * The count behind each of these ADJUSTMENT movements, for a part's history
 * (#759): its reason, who counted and who approved. Movements with no count
 * are absent from the map.
 */
export async function countsOfMovements(
  tx: TenantTx,
  workspaceId: string,
  movementIds: readonly string[],
): Promise<Map<string, StockMovementCount>> {
  const ids = [...new Set(movementIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      count: stockCounts,
      counterName: counters.displayName,
      deciderName: deciders.displayName,
    })
    .from(stockCounts)
    .leftJoin(counters, eq(counters.id, stockCounts.countedByPrincipalId))
    .leftJoin(deciders, eq(deciders.id, stockCounts.decidedByPrincipalId))
    .where(and(eq(stockCounts.workspaceId, workspaceId), inArray(stockCounts.adjustmentMovementId, ids)));
  return new Map(
    rows.flatMap(({ count, counterName, deciderName }) =>
      count.adjustmentMovementId === null
        ? []
        : [
            [
              count.adjustmentMovementId,
              {
                id: count.id,
                countedQuantity: count.countedQuantity,
                systemQuantity: count.systemQuantity,
                reasonCode: count.reasonCode,
                reasonText: count.reasonText,
                countedBy: actor(count.countedByPrincipalId, counterName),
                approvedBy:
                  count.decidedByPrincipalId === null ? null : actor(count.decidedByPrincipalId, deciderName),
              },
            ] as const,
          ],
    ),
  );
}
