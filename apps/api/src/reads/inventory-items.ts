import {
  inventoryItemDetail,
  inventoryItemListQuery,
  inventoryItemListResponse,
  inventoryItemNameKey,
  type ListSort,
  type Role,
} from "@routiq/contracts";
import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { branches, categories, inventoryItems, stockBuckets, stockLocations } from "../db/schema.js";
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
import { invalidRequest, notFound } from "./read-gate.js";

/**
 * Every role with Stock work (docs/specs/stock.md, Proposed 2): Direction, the
 * Administrateur and Finance, and the Technicien who receives, issues and
 * counts. The counter and drivers have no Stock access.
 */
export const STOCK_READER_ROLES: readonly Role[] = ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"];

const NAME_SORT: ListSort<"name"> = { field: "name", direction: "asc" };
// name_key is unique per workspace, so it orders the list totally with the id.
const nameColumn: KeysetColumn = { column: inventoryItems.nameKey, bind: bindText, accepts: (value) => typeof value === "string" };

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * "fil" finds "Filtre à huile" (the name starts with it) and "huile" finds it
 * too (a word starts with it), whatever the case and accents: both sides are
 * the name key. A word starts after a space, a hyphen, an apostrophe, a slash
 * or an opening bracket.
 */
export function nameMatches(search: string): SQL | undefined {
  const key = inventoryItemNameKey(search);
  if (key === "") return undefined;
  const needle = escapeLike(key);
  const patterns = [`${needle}%`, ...[" ", "-", "'", "/", "("].map((separator) => `%${separator}${needle}%`)];
  return or(...patterns.map((pattern) => sql`${inventoryItems.nameKey} LIKE ${pattern}`));
}

const itemColumns = {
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
};

function selectItems(tx: TenantTx) {
  return tx
    .select(itemColumns)
    .from(inventoryItems)
    .leftJoin(
      categories,
      and(eq(categories.workspaceId, inventoryItems.workspaceId), eq(categories.id, inventoryItems.categoryId)),
    );
}

type ItemRow = Awaited<ReturnType<ReturnType<typeof selectItems>["where"]>>[number];

function toItem(row: ItemRow) {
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
  };
}

/** What each store of the caller's branches holds of these parts (#758): a store belongs to a branch, so its quantities are branch-scoped. */
async function storeBalances(tx: TenantTx, auth: AuthContext, itemIds: string[]) {
  if (itemIds.length === 0) return [];
  const conditions: SQL[] = [eq(stockBuckets.workspaceId, auth.workspaceId), inArray(stockBuckets.itemId, itemIds)];
  if (auth.branchScope !== "ALL") {
    conditions.push(auth.branchScope.length === 0 ? sql`false` : inArray(stockLocations.branchId, [...auth.branchScope]));
  }
  const rows = await tx
    .select({
      itemId: stockBuckets.itemId,
      locationId: stockLocations.id,
      locationName: stockLocations.name,
      branchId: stockLocations.branchId,
      branchCode: branches.code,
      quantity: stockBuckets.qtyOnHand,
    })
    .from(stockBuckets)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockBuckets.workspaceId), eq(stockLocations.id, stockBuckets.locationId)),
    )
    .innerJoin(
      branches,
      and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)),
    )
    .where(and(...conditions))
    .orderBy(asc(stockLocations.name));
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

const itemParams = z.object({ itemId: z.uuid() });

/**
 * The parts reads (#753). A part belongs to the workspace, not to a branch, so
 * the gate is workspace-wide; quantities per store are narrowed to the caller's
 * branches.
 */
export function registerInventoryReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  const deps = { db, requireAuth };

  defineRead(
    app,
    deps,
    { path: "/v1/inventory-items", module: "INVENTORY", roles: STOCK_READER_ROLES, branchScope: "workspace" },
    async ({ req, auth, read }) => {
      const parsed = inventoryItemListQuery.safeParse(req.query);
      if (!parsed.success) throw invalidRequest();
      const { q, includeInactive, cursor, limit } = parsed.data;
      const sort = NAME_SORT;
      const decoded = cursor === undefined ? undefined : decodeKeysetCursor(cursor, sort);
      if (cursor !== undefined && decoded === undefined) throw invalidRequest();

      const conditions: SQL[] = [eq(inventoryItems.workspaceId, auth.workspaceId)];
      if (includeInactive !== true) conditions.push(eq(inventoryItems.active, true));
      const match = q === undefined ? undefined : nameMatches(q);
      if (match !== undefined) conditions.push(match);
      if (decoded !== undefined) conditions.push(afterKeyset(nameColumn, sort.direction, inventoryItems.id, decoded));

      const { rows, page, onHand } = await read(async (tx) => {
        const rows = await selectItems(tx)
          .where(and(...conditions))
          .orderBy(...keysetOrderBy(nameColumn, sort.direction, inventoryItems.id))
          // One extra row is the has-next probe, never returned.
          .limit(limit + 1);
        const page = rows.slice(0, limit);
        return { rows, page, onHand: await storeBalances(tx, auth, page.map((row) => row.id)) };
      });
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit && last !== undefined ? encodeKeysetCursor(sort, last.nameKey, last.id) : null;
      return inventoryItemListResponse.parse({
        items: page.map((row) => ({ ...toItem(row), onHand: onHand.filter((store) => store.itemId === row.id) })),
        nextCursor,
      });
    },
  );

  defineRead(
    app,
    deps,
    { path: "/v1/inventory-items/:itemId", module: "INVENTORY", roles: STOCK_READER_ROLES, branchScope: "workspace" },
    async ({ req, auth, read }) => {
      const params = itemParams.safeParse(req.params);
      if (!params.success) throw notFound();
      const found = await read(async (tx) => {
        const [row] = await selectItems(tx)
          .where(and(eq(inventoryItems.workspaceId, auth.workspaceId), eq(inventoryItems.id, params.data.itemId)))
          .limit(1);
        if (row === undefined) return undefined;
        const onHand = await storeBalances(tx, auth, [row.id]);
        return { row, onHand };
      });
      if (found === undefined) throw notFound();
      return inventoryItemDetail.parse({ ...toItem(found.row), onHand: found.onHand });
    },
  );
}
