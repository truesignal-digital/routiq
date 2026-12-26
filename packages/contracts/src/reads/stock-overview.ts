import { z } from "zod";
import { STOCK_MOVEMENT_KINDS } from "../commands/stock-receipt.js";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { inventoryItem, inventoryItemListQuery } from "./inventory.js";
import { listQuery, listResponse } from "./list.js";
import { stockMovementListItem } from "./stock-movements.js";

/** `branchId` narrows to one branch inside the caller's scope; it never widens it. */
const branchId = z.uuid().optional();

/** `GET /v1/stock/summary?branchId=`. */
export const stockSummaryQuery = z.object({ branchId });

/**
 * Goods between two stores: they left one and nobody has confirmed them at the
 * other, so they are on no shelf and in no store's value. `outgoingUnits` left
 * the stores in view, `incomingUnits` are on their way to them; over the whole
 * company both name the same goods. `valueMinor` is what the outgoing units
 * are carried at: it stays with the branch that sent them until the arrival.
 * Litres and pieces add up to nothing a person can count, so a figure over
 * several items is `outgoingItems` and `incomingItems`: how many items moved.
 */
export const stockInTransit = z.object({
  outgoingUnits: z.number().int().nonnegative(),
  incomingUnits: z.number().int().nonnegative(),
  outgoingItems: z.number().int().nonnegative(),
  incomingItems: z.number().int().nonnegative(),
  valueMinor: z.number().int().nonnegative(),
});

/**
 * Items under their minimum. An item has one minimum for the whole company, so
 * it is compared with what every store holds together, on the shelves, whatever
 * branch the reader is looking at. `withoutMinimum` items were never given one:
 * nothing is known about them, which is not the same as enough stock.
 */
export const stockBelowMinimum = z.object({
  below: z.number().int().nonnegative(),
  withMinimum: z.number().int().nonnegative(),
  withoutMinimum: z.number().int().nonnegative(),
});

/**
 * `GET /v1/stock/summary` (#760): the Stock Overview's tiles, over the stores
 * of the caller's branches. The store value is the sum of the buckets' values,
 * a negative bucket included (`negativeBalanceCount` says how many parts hold
 * one). `countsWaiting` is how many counts wait for a decision in those
 * stores (#759): null for Finance, who does not read counts.
 */
export const stockSummary = z.object({
  /** When these figures were read. */
  asOf: z.iso.datetime(),
  storeValueMinor: z.number().int(),
  currency: z.string(),
  /** Active parts in the workspace's catalogue. */
  partCount: z.number().int().nonnegative(),
  /** Parts with more than zero on hand in the caller's stores. */
  partsInStock: z.number().int().nonnegative(),
  /** Parts with at least one store below zero. */
  negativeBalanceCount: z.number().int().nonnegative(),
  /** Counts SUBMITTED in the caller's stores; null for a role that does not read counts. */
  countsWaiting: z.number().int().nonnegative().nullable(),
  inTransit: stockInTransit,
  /** Null for a caller who does not read every store: the company's total is not theirs to see. */
  belowMinimum: stockBelowMinimum.nullable(),
});

/** Which parts the levels list keeps: every part, those below zero, or those under their minimum. */
export const STOCK_LEVEL_FILTERS = ["negative", "below_minimum"] as const;
export type StockLevelFilter = (typeof STOCK_LEVEL_FILTERS)[number];

/**
 * `GET /v1/stock/levels`: the Parts tab's list with what each part holds. The
 * same filters as the parts list (`q`, `includeInactive`), plus `only` and
 * `branchId`. `only=below_minimum` matches nothing for a caller who does not
 * read every store (`minimumsChecked` is false).
 * Ordered by name; keyset paged (ADR-0003).
 */
export const stockLevelListQuery = inventoryItemListQuery.extend({
  only: z.enum(STOCK_LEVEL_FILTERS).optional(),
  branchId,
});

/**
 * One part with its balance over the caller's stores. `valueMinor` is the sum
 * of its buckets' values (exact); `averageUnitCostMinor` is that value over the
 * quantity, rounded half-even for display only, never stored and never summed.
 * Both are null for a role that does not read value, and the average is null
 * when nothing is on hand. `negativeBalance` flags a part one of whose stores
 * is below zero; it is a quantity, so every reader sees it. `branches` says
 * where the quantity is; `inTransit` is beside it, never inside it.
 * `minimumCheck` compares the whole company's shelves with the item's minimum:
 * null when it has none or is inactive, or for a caller who does not read
 * every store.
 */
export const stockLevel = inventoryItem.extend({
  quantity: z.number().int(),
  averageUnitCostMinor: z.number().int().nullable(),
  valueMinor: z.number().int().nullable(),
  negativeBalance: z.boolean(),
  branches: z.array(z.object({ id: z.uuid(), name: z.string(), quantity: z.number().int() })),
  inTransit: stockInTransit.pick({ outgoingUnits: true, incomingUnits: true }),
  minimumCheck: z.object({ companyQuantity: z.number().int(), below: z.boolean() }).nullable(),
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
  /** Whether this caller reads every store, so minimums could be compared at all. */
  minimumsChecked: z.boolean(),
});

/**
 * `GET /v1/stock/movements` (the Movements tab): every movement of the
 * caller's stores, newest first, by date then number, filterable by kind,
 * part and branch. `search` takes a movement's number ("42", "#42") or part of
 * the part's name.
 */
export const stockLedgerQuery = listQuery(
  {
    kind: z.enum(STOCK_MOVEMENT_KINDS).optional(),
    itemId: z.uuid().optional(),
    search: z.string().trim().max(160).optional(),
    branchId,
  },
  { defaultLimit: 50 },
);

/**
 * One movement of the store with its part. Value and unit price are null for a
 * role outside `STOCK_VALUE_ROLES` (the Technicien sees quantities), as on
 * every movement read (#834).
 */
export const stockLedgerItem = stockMovementListItem.extend({
  item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
});

export const stockLedgerResponse = listResponse(stockLedgerItem).extend({
  valueShown: z.boolean(),
});

export type StockSummary = z.infer<typeof stockSummary>;
export type StockBelowMinimum = z.infer<typeof stockBelowMinimum>;
export type StockLevel = z.infer<typeof stockLevel>;
export type StockLevelTotal = z.infer<typeof stockLevelTotal>;
export type StockLevelListQuery = z.input<typeof stockLevelListQuery>;
export type StockLevelListResponse = z.infer<typeof stockLevelListResponse>;
export type StockLedgerQuery = z.input<typeof stockLedgerQuery>;
export type StockLedgerItem = z.infer<typeof stockLedgerItem>;
export type StockLedgerResponse = z.infer<typeof stockLedgerResponse>;
