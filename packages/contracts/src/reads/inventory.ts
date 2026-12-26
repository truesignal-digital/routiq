import { z } from "zod";
import { INVENTORY_UNITS, INVENTORY_ITEM_NAME_MAX } from "../commands/inventory-item.js";
import { listQuery, listResponse } from "./list.js";

const queryBoolean = z.enum(["true", "false"]).transform((value) => value === "true");

/**
 * `GET /v1/inventory-items` (docs/specs/stock.md, #753): the parts list and the
 * part picker's search as you type. `q` matches the start of the name or of
 * any word in it, ignoring case and accents ("fil" and "huile" both find
 * "Filtre à huile"). Active parts only unless `includeInactive=true`. Ordered
 * by name; keyset paged (ADR-0003).
 */
export const inventoryItemListQuery = listQuery(
  {
    q: z.string().max(INVENTORY_ITEM_NAME_MAX).optional(),
    includeInactive: queryBoolean.optional(),
  },
  { defaultLimit: 50 },
);

export const inventoryItemCategory = z.object({
  id: z.uuid(),
  code: z.string(),
  labelFr: z.string(),
  labelEn: z.string(),
});

/** A part as the list, the picker and its page show it. */
export const inventoryItem = z.object({
  id: z.uuid(),
  name: z.string(),
  unit: z.enum(INVENTORY_UNITS),
  category: inventoryItemCategory.nullable(),
  minimumQuantity: z.number().int().nullable(),
  active: z.boolean(),
  /** So an edit can send it as expectedVersion. */
  rowVersion: z.number().int().positive(),
});

/**
 * One store's balance of the part (#758): what the issue form shows and warns
 * against. Quantities only: value is for the roles that read it (Proposed 2)
 * and comes with the Stock Overview (slice 5). A store that never held the
 * part is absent; a negative quantity is an overdrawn store.
 */
export const inventoryItemOnHand = z.object({
  locationId: z.uuid(),
  locationName: z.string(),
  branchId: z.uuid(),
  /** The store's branch by code, as a vehicle names its branch. */
  branchCode: z.string(),
  quantity: z.number().int(),
});

/**
 * One row of the list: the part, and how many each store of the caller's
 * branches holds, so whoever picks a part sees whether there is any.
 */
export const inventoryListItem = inventoryItem.extend({
  onHand: z.array(inventoryItemOnHand.pick({ branchCode: true, quantity: true })),
});

export const inventoryItemListResponse = listResponse(inventoryListItem);

/** `GET /v1/inventory-items/:itemId`: the part, and its balance in each store of the caller's branches. */
export const inventoryItemDetail = inventoryItem.extend({
  onHand: z.array(inventoryItemOnHand),
});

export type InventoryItemListQuery = z.input<typeof inventoryItemListQuery>;
export type InventoryItem = z.infer<typeof inventoryItem>;
export type InventoryListItem = z.infer<typeof inventoryListItem>;
export type InventoryItemCategory = z.infer<typeof inventoryItemCategory>;
export type InventoryItemListResponse = z.infer<typeof inventoryItemListResponse>;
export type InventoryItemDetail = z.infer<typeof inventoryItemDetail>;
export type InventoryItemOnHand = z.infer<typeof inventoryItemOnHand>;
