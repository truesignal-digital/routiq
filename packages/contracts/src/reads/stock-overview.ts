import { z } from "zod";
import type { Role } from "../roles.js";
import { STOCK_MOVEMENT_KINDS } from "../commands/stock-receipt.js";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { inventoryItem, inventoryItemListQuery } from "./inventory.js";
import { listQuery, listResponse } from "./list.js";
import { stockMovementListItem } from "./stock-movements.js";

/**
 * Who reads what the store is worth (docs/specs/stock.md, Proposed 2, accepted
 * by the owner): average price, value and the store total go to Direction, the
 * Administrateur and Finance. The Technicien reads quantities only; the counter
 * and drivers have no Stock access at all.
 */
export const STOCK_VALUE_ROLES = ["DIRECTOR", "ADMIN", "FINANCE"] as const satisfies readonly Role[];

export function seesStockValue(role: Role | undefined): boolean {
  return role !== undefined && (STOCK_VALUE_ROLES as readonly Role[]).includes(role);
}

/**
 * `GET /v1/stock/summary` (#760): the Stock Overview's tiles, over the stores
 * of the caller's branches. The store value is the sum of the buckets' values,
 * a negative bucket included (`negativeBalanceCount` says how many parts hold
 * one). Counts waiting arrive with counts (slice 6).
 */
export const stockSummary = z.object({
  storeValueMinor: z.number().int(),
  currency: z.string(),
  /** Active parts in the workspace's catalogue. */
  partCount: z.number().int().nonnegative(),
  /** Parts with more than zero on hand in the caller's stores. */
  partsInStock: z.number().int().nonnegative(),
  /** Parts with at least one store below zero. */
  negativeBalanceCount: z.number().int().nonnegative(),
});

/** Which parts the levels list keeps: every part, or only those below zero. */
export const STOCK_LEVEL_FILTERS = ["negative"] as const;
export type StockLevelFilter = (typeof STOCK_LEVEL_FILTERS)[number];

/**
 * `GET /v1/stock/levels`: the Parts tab's list with what each part holds. The
 * same filters as the parts list (`q`, `includeInactive`), plus `only=negative`.
 * Ordered by name; keyset paged (ADR-0003).
 */
export const stockLevelListQuery = inventoryItemListQuery.extend({
  only: z.enum(STOCK_LEVEL_FILTERS).optional(),
});

/**
 * One part with its balance over the caller's stores. `valueMinor` is the sum
 * of its buckets' values (exact); `averageUnitCostMinor` is that value over the
 * quantity, rounded half-even for display only, never stored and never summed.
 * Both are null for a role that does not read value, and the average is null
 * when nothing is on hand. `negativeBalance` flags a part one of whose stores
 * is below zero; it is a quantity, so every reader sees it.
 */
export const stockLevel = inventoryItem.extend({
  quantity: z.number().int(),
  averageUnitCostMinor: z.number().int().nullable(),
  valueMinor: z.number().int().nullable(),
  negativeBalance: z.boolean(),
});

/**
 * The total of every part the query matches, not only this page: it equals the
 * sum of the rows' values to the franc once every page is loaded.
 * `includesFlagged` says it counts parts below zero.
 */
export const stockLevelTotal = z.object({
  valueMinor: z.number().int(),
  currency: z.string(),
  includesFlagged: z.boolean(),
  flaggedParts: z.number().int().nonnegative(),
});

export const stockLevelListResponse = listResponse(stockLevel).extend({
  /** Whether this caller reads value; when false every value is null and `total` is null. */
  valueShown: z.boolean(),
  total: stockLevelTotal.nullable(),
});

/**
 * `GET /v1/stock/movements` (the Movements tab): every movement of the
 * caller's stores, newest first, by date then number, filterable by kind and
 * part.
 */
export const stockLedgerQuery = listQuery(
  {
    kind: z.enum(STOCK_MOVEMENT_KINDS).optional(),
    itemId: z.uuid().optional(),
  },
  { defaultLimit: 50 },
);

/**
 * One movement of the store with its part. Value and unit price are null for a
 * role that does not read value (the Technicien sees quantities).
 */
export const stockLedgerItem = stockMovementListItem.extend({
  item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
  valueMinor: z.number().int().nullable(),
});

export const stockLedgerResponse = listResponse(stockLedgerItem).extend({
  valueShown: z.boolean(),
});

export type StockSummary = z.infer<typeof stockSummary>;
export type StockLevel = z.infer<typeof stockLevel>;
export type StockLevelTotal = z.infer<typeof stockLevelTotal>;
export type StockLevelListQuery = z.input<typeof stockLevelListQuery>;
export type StockLevelListResponse = z.infer<typeof stockLevelListResponse>;
export type StockLedgerQuery = z.input<typeof stockLedgerQuery>;
export type StockLedgerItem = z.infer<typeof stockLedgerItem>;
export type StockLedgerResponse = z.infer<typeof stockLedgerResponse>;
