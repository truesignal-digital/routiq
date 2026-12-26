import {
  STOCK_VALUE_ROLES,
  seesStockValue,
  stockLevelListQuery,
  stockLevelListResponse,
  stockSummary,
  stockSummaryQuery,
  type ListSort,
} from "@routiq/contracts";
import { displayedAverageUnitCost } from "@routiq/domain";
import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { branches, categories, inventoryItems, stockBuckets, stockCounts, stockLocations } from "../db/schema.js";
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
import { inTransitPerItem } from "./stock-in-transit.js";
import { seesEveryStore, storeInScope } from "./stock-scope.js";

/**
 * Each part's balance over the stores of the caller's branches, or of the one
 * they asked for, summed from `stock_buckets`: the cache every stock command
 * writes in the same transaction as its movement, and which a test holds equal
 * to the sum of the movements (stock-overview.test.ts). Sums of bigint columns
 * come back as numeric text; every figure is a whole number of francs or units.
 */
function levelsPerItem(tx: TenantTx, auth: AuthContext, branchId?: string) {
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
    .where(and(eq(stockBuckets.workspaceId, auth.workspaceId), storeInScope(auth, branchId)))
    .groupBy(stockBuckets.itemId)
    .as("levels");
}

/**
 * What every store holds of each item together. Its column has its own name:
 * Drizzle writes a subquery's column without the subquery's, so a second
 * `quantity` in the same query would be ambiguous.
 */
function companyPerItem(tx: TenantTx, auth: AuthContext) {
  return tx
    .select({
      itemId: stockBuckets.itemId,
      companyQuantity: sql<string>`sum(${stockBuckets.qtyOnHand})`.as("company_quantity"),
    })
    .from(stockBuckets)
    .where(eq(stockBuckets.workspaceId, auth.workspaceId))
    .groupBy(stockBuckets.itemId)
    .as("company");
}

/** Where each of these items is, branch by branch; a branch that holds none is left out. */
async function quantitiesByBranch(tx: TenantTx, auth: AuthContext, itemIds: readonly string[], branchId?: string) {
  if (itemIds.length === 0) return [];
  return tx
    .select({
      itemId: stockBuckets.itemId,
      id: branches.id,
      name: branches.name,
      quantity: sql<string>`sum(${stockBuckets.qtyOnHand})`,
    })
    .from(stockBuckets)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockBuckets.workspaceId), eq(stockLocations.id, stockBuckets.locationId)),
    )
    .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
    .where(
      and(
        eq(stockBuckets.workspaceId, auth.workspaceId),
        inArray(stockBuckets.itemId, [...itemIds]),
        storeInScope(auth, branchId),
      ),
    )
    .groupBy(stockBuckets.itemId, branches.id, branches.name)
    .having(sql`sum(${stockBuckets.qtyOnHand}) <> 0`)
    .orderBy(asc(branches.name));
}

/** Fewer on every shelf together than the item's minimum. No minimum is not "enough": it is never true. */
function belowMinimumSql(companyQuantity: SQL.Aliased<string>): SQL {
  return sql`(${inventoryItems.minimumQuantity} is not null and coalesce(${companyQuantity}, 0) < ${inventoryItems.minimumQuantity})`;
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
    async ({ req, auth, read }) => {
      const parsed = stockSummaryQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { branchId } = parsed.data;
      return read(async (tx) => {
        const levels = levelsPerItem(tx, auth, branchId);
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
              .where(and(eq(stockCounts.workspaceId, auth.workspaceId), eq(stockCounts.status, "SUBMITTED"), storeInScope(auth, branchId)))
          : [];
        const moving = inTransitPerItem(tx, auth, branchId);
        const [inTransit] = await tx
          .select({
            outgoing: sql<string>`coalesce(sum(${moving.outgoing}), 0)`,
            incoming: sql<string>`coalesce(sum(${moving.incoming}), 0)`,
            outgoingItems: sql<number>`count(*) filter (where ${moving.outgoing} > 0)::int`,
            incomingItems: sql<number>`count(*) filter (where ${moving.incoming} > 0)::int`,
            value: sql<string>`coalesce(sum(${moving.carriedValue}), 0)`,
          })
          .from(moving);
        // The whole company's shelves, whatever branch is asked for: the
        // minimum is one number for all of them.
        const company = companyPerItem(tx, auth);
        const [minimums] = (await seesEveryStore(tx, auth))
          ? await tx
              .select({
                below: sql<number>`count(*) filter (where ${belowMinimumSql(company.companyQuantity)})::int`,
                withMinimum: sql<number>`count(${inventoryItems.minimumQuantity})::int`,
                items: sql<number>`count(*)::int`,
              })
              .from(inventoryItems)
              .leftJoin(company, eq(company.itemId, inventoryItems.id))
              .where(and(eq(inventoryItems.workspaceId, auth.workspaceId), eq(inventoryItems.active, true)))
          : [];
        return stockSummary.parse({
          asOf: new Date().toISOString(),
          storeValueMinor: Number(totals?.storeValue ?? 0),
          currency: "XAF",
          partCount: catalogue?.count ?? 0,
          partsInStock: totals?.partsInStock ?? 0,
          negativeBalanceCount: totals?.negative ?? 0,
          countsWaiting: readsCounts ? (waiting?.count ?? 0) : null,
          inTransit: {
            outgoingUnits: Number(inTransit?.outgoing ?? 0),
            incomingUnits: Number(inTransit?.incoming ?? 0),
            outgoingItems: inTransit?.outgoingItems ?? 0,
            incomingItems: inTransit?.incomingItems ?? 0,
            valueMinor: Number(inTransit?.value ?? 0),
          },
          belowMinimum:
            minimums === undefined
              ? null
              : {
                  below: minimums.below,
                  withMinimum: minimums.withMinimum,
                  withoutMinimum: minimums.items - minimums.withMinimum,
                },
        });
      });
    },
  );

  defineRead(
    app,
    deps,
    { path: "/v1/stock/levels", module: "INVENTORY", roles: STOCK_READER_ROLES, branchScope: "per-record" },
    async ({ req, auth, read }) => {
      const parsed = stockLevelListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { q, includeInactive, only, branchId, cursor, limit } = parsed.data;
      const decoded = cursor === undefined ? undefined : decodeKeysetCursor(cursor, NAME_SORT);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();
      const valueShown = seesStockValue(auth.role);

      return read(async (tx) => {
        const levels = levelsPerItem(tx, auth, branchId);
        const moving = inTransitPerItem(tx, auth, branchId);
        const company = companyPerItem(tx, auth);
        const minimumsChecked = await seesEveryStore(tx, auth);
        const quantity = sql`coalesce(${levels.quantity}, 0)`;
        const value = sql`coalesce(${levels.value}, 0)`;
        const negative = sql`coalesce(${levels.negative}, false)`;

        const conditions: SQL[] = [eq(inventoryItems.workspaceId, auth.workspaceId)];
        // An inactive part still holding stock, or with some on the road, stays
        // listed: the default list then adds up to the store value on the Overview.
        if (includeInactive !== true) {
          conditions.push(
            or(
              eq(inventoryItems.active, true),
              sql`${quantity} <> 0`,
              sql`${value} <> 0`,
              sql`coalesce(${moving.outgoing}, 0) + coalesce(${moving.incoming}, 0) <> 0`,
            )!,
          );
        }
        const match = q === undefined ? undefined : nameMatches(q);
        if (match !== undefined) conditions.push(match);
        if (only === "negative") conditions.push(sql`${negative}`);
        if (only === "below_minimum") {
          conditions.push(
            minimumsChecked ? and(eq(inventoryItems.active, true), belowMinimumSql(company.companyQuantity))! : sql`false`,
          );
        }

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
              outgoing: sql<string>`coalesce(${moving.outgoing}, 0)`,
              incoming: sql<string>`coalesce(${moving.incoming}, 0)`,
              companyQuantity: sql<string>`coalesce(${company.companyQuantity}, 0)`,
            })
            .from(inventoryItems)
            .leftJoin(
              categories,
              and(eq(categories.workspaceId, inventoryItems.workspaceId), eq(categories.id, inventoryItems.categoryId)),
            )
            .leftJoin(levels, eq(levels.itemId, inventoryItems.id))
            .leftJoin(moving, eq(moving.itemId, inventoryItems.id))
            .leftJoin(company, eq(company.itemId, inventoryItems.id));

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
            .leftJoin(moving, eq(moving.itemId, inventoryItems.id))
            .leftJoin(company, eq(company.itemId, inventoryItems.id))
            .where(and(...conditions));
          const flagged = sum?.flagged ?? 0;
          total = { valueMinor: Number(sum?.value ?? 0), currency: "XAF", includesFlagged: flagged > 0, flaggedParts: flagged };
        }

        const page = rows.slice(0, limit);
        const last = page.at(-1);
        const nextCursor =
          rows.length > limit && last !== undefined ? encodeKeysetCursor(NAME_SORT, last.nameKey, last.id) : null;
        const places = await quantitiesByBranch(
          tx,
          auth,
          page.map((row) => row.id),
          branchId,
        );
        return stockLevelListResponse.parse({
          valueShown,
          total,
          minimumsChecked,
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
              branches: places
                .filter((place) => place.itemId === row.id)
                .map(({ id, name, quantity }) => ({ id, name, quantity: Number(quantity) })),
              inTransit: { outgoingUnits: Number(row.outgoing), incomingUnits: Number(row.incoming) },
              minimumCheck:
                minimumsChecked && row.active && row.minimumQuantity !== null
                  ? {
                      companyQuantity: Number(row.companyQuantity),
                      below: Number(row.companyQuantity) < row.minimumQuantity,
                    }
                  : null,
            };
          }),
        });
      });
    },
  );
}
