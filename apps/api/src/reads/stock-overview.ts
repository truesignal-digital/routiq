import {
  STOCK_VALUE_ROLES,
  seesStockValue,
  stockLevelListQuery,
  stockLevelListResponse,
  stockSummary,
  type ListSort,
} from "@routiq/contracts";
import { displayedAverageUnitCost } from "@routiq/domain";
import { and, eq, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { categories, inventoryItems, stockBuckets, stockCounts, stockLocations } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import {
  afterKeyset,
  bindText,
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetOrderBy,
  type KeysetColumn,
} from "./cursor.js";
import { defineRead } from "./define-read.js";
import { nameMatches, STOCK_READER_ROLES } from "./inventory-items.js";
import { invalidRequest } from "./read-gate.js";
import { STOCK_COUNT_READER_ROLES } from "./stock-counts.js";
import { inCallerBranches } from "./stock-movements.js";

/**
 * Each part's balance over the stores of the caller's branches, summed from
 * `stock_buckets`: the cache every stock command writes in the same
 * transaction as its movement, and which a test holds equal to the sum of the
 * movements (stock-overview.test.ts). Sums of bigint columns come back as
 * numeric text; every figure is a whole number of francs or units.
 */
function levelsPerItem(tx: TenantTx, auth: AuthContext) {
  return tx
    .select({
      itemId: stockBuckets.itemId,
      quantity: sql<string>`sum(${stockBuckets.qtyOnHand})`.as("quantity"),
      value: sql<string>`sum(${stockBuckets.totalValueMinor})`.as("value"),
      negative: sql<boolean>`bool_or(${stockBuckets.qtyOnHand} < 0)`.as("negative"),
    })
    .from(stockBuckets)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockBuckets.workspaceId), eq(stockLocations.id, stockBuckets.locationId)),
    )
    .where(and(eq(stockBuckets.workspaceId, auth.workspaceId), inCallerBranches(auth)))
    .groupBy(stockBuckets.itemId)
    .as("levels");
}

const NAME_SORT: ListSort<"name"> = { field: "name", direction: "asc" };
const nameColumn: KeysetColumn = { column: inventoryItems.nameKey, bind: bindText, accepts: (value) => typeof value === "string" };

/**
 * The Stock Overview and the parts list with value (#760, docs/specs/stock.md
 * Reads). Store value, average price and value per part go to the roles of
 * Proposed 2 only; the Technicien reads the levels' quantities.
 */
export function registerStockOverviewReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  const deps = { db, requireAuth };

  defineRead(
    app,
    deps,
    { path: "/v1/stock/summary", module: "INVENTORY", roles: STOCK_VALUE_ROLES, branchScope: "per-record" },
    async ({ auth, read }) =>
      read(async (tx) => {
        const levels = levelsPerItem(tx, auth);
        const [totals] = await tx
          .select({
            storeValue: sql<string>`coalesce(sum(${levels.value}), 0)`,
            partsInStock: sql<number>`count(*) filter (where ${levels.quantity} > 0)::int`,
            negative: sql<number>`count(*) filter (where ${levels.negative})::int`,
          })
          .from(levels);
        const [catalogue] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.workspaceId, auth.workspaceId), eq(inventoryItems.active, true)));
        // Counts waiting (#759), in the caller's stores, for the roles that read counts.
        const readsCounts = STOCK_COUNT_READER_ROLES.includes(auth.role);
        const [waiting] = readsCounts
          ? await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(stockCounts)
              .innerJoin(
                stockLocations,
                and(eq(stockLocations.workspaceId, stockCounts.workspaceId), eq(stockLocations.id, stockCounts.locationId)),
              )
              .where(and(eq(stockCounts.workspaceId, auth.workspaceId), eq(stockCounts.status, "SUBMITTED"), inCallerBranches(auth)))
          : [];
        return stockSummary.parse({
          storeValueMinor: Number(totals?.storeValue ?? 0),
          currency: "XAF",
          partCount: catalogue?.count ?? 0,
          partsInStock: totals?.partsInStock ?? 0,
          negativeBalanceCount: totals?.negative ?? 0,
          countsWaiting: readsCounts ? (waiting?.count ?? 0) : null,
        });
      }),
  );

  defineRead(
    app,
    deps,
    { path: "/v1/stock/levels", module: "INVENTORY", roles: STOCK_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = stockLevelListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { q, includeInactive, only, cursor, limit } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeKeysetCursor(cursor, NAME_SORT);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();
      const valueShown = seesStockValue(auth.role);

      return read(async (tx) => {
        const levels = levelsPerItem(tx, auth);
        const quantity = sql`coalesce(${levels.quantity}, 0)`;
        const value = sql`coalesce(${levels.value}, 0)`;
        const negative = sql`coalesce(${levels.negative}, false)`;

        const conditions: SQL[] = [eq(inventoryItems.workspaceId, auth.workspaceId)];
        // An inactive part still holding stock stays listed: the default list
        // then adds up to the store value on the Overview.
        if (includeInactive !== true) {
          conditions.push(or(eq(inventoryItems.active, true), sql`${quantity} <> 0`, sql`${value} <> 0`)!);
        }
        const match = q === undefined ? undefined : nameMatches(q);
        if (match !== undefined) conditions.push(match);
        if (only === "negative") conditions.push(sql`${negative}`);

        const from = () =>
          tx
            .select({
              id: inventoryItems.id,
              name: inventoryItems.name,
              nameKey: inventoryItems.nameKey,
              unit: inventoryItems.unit,
              minimumQuantity: inventoryItems.minimumQuantity,
              active: inventoryItems.active,
              rowVersion: inventoryItems.rowVersion,
              categoryId: categories.id,
              categoryCode: categories.code,
              categoryLabelFr: categories.labelFr,
              categoryLabelEn: categories.labelEn,
              quantity: sql<string>`${quantity}`,
              value: sql<string>`${value}`,
              negative: sql<boolean>`${negative}`,
            })
            .from(inventoryItems)
            .leftJoin(
              categories,
              and(eq(categories.workspaceId, inventoryItems.workspaceId), eq(categories.id, inventoryItems.categoryId)),
            )
            .leftJoin(levels, eq(levels.itemId, inventoryItems.id));

        const pageConditions =
          decoded === undefined
            ? conditions
            : [...conditions, afterKeyset(nameColumn, NAME_SORT.direction, inventoryItems.id, decoded)];
        const rows = await from()
          .where(and(...pageConditions))
          .orderBy(...keysetOrderBy(nameColumn, NAME_SORT.direction, inventoryItems.id))
          // One extra row is the has-next probe, never returned.
          .limit(limit + 1);

        // The total of every matching part, not of this page: the sum of the
        // rows' exact values, so it matches them to the franc.
        let total = null;
        if (valueShown) {
          const [sum] = await tx
            .select({
              value: sql<string>`coalesce(sum(${value}), 0)`,
              flagged: sql<number>`count(*) filter (where ${negative})::int`,
            })
            .from(inventoryItems)
            .leftJoin(levels, eq(levels.itemId, inventoryItems.id))
            .where(and(...conditions));
          const flagged = sum?.flagged ?? 0;
          total = { valueMinor: Number(sum?.value ?? 0), currency: "XAF", includesFlagged: flagged > 0, flaggedParts: flagged };
        }

        const page = rows.slice(0, limit);
        const last = page.at(-1);
        const nextCursor =
          rows.length > limit && last !== undefined ? encodeKeysetCursor(NAME_SORT, last.nameKey, last.id) : null;
        return stockLevelListResponse.parse({
          valueShown,
          total,
          nextCursor,
          items: page.map((row) => {
            const held = BigInt(row.quantity);
            const worth = BigInt(row.value);
            const average = displayedAverageUnitCost(held, worth);
            return {
              id: row.id,
              name: row.name,
              unit: row.unit,
              category:
                row.categoryId === null
                  ? null
                  : {
                      id: row.categoryId,
                      code: row.categoryCode ?? "",
                      labelFr: row.categoryLabelFr ?? "",
                      labelEn: row.categoryLabelEn ?? "",
                    },
              minimumQuantity: row.minimumQuantity,
              active: row.active,
              rowVersion: row.rowVersion,
              quantity: Number(held),
              averageUnitCostMinor: valueShown && average !== null ? Number(average) : null,
              valueMinor: valueShown ? Number(worth) : null,
              negativeBalance: row.negative,
            };
          }),
        });
      });
    },
  );
}
