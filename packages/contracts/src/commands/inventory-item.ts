import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * A part (Article, docs/specs/stock.md) is counted in one of these units, in
 * whole numbers: parts are counted, and oil is bought and issued in whole
 * litres in the pilot. Fractions are Later.
 */
export const INVENTORY_UNITS = ["PIECE", "SET", "LITRE", "KG", "METRE", "PAIR"] as const;
export type InventoryUnit = (typeof INVENTORY_UNITS)[number];

export const INVENTORY_ITEM_NAME_MAX = 120;

/**
 * The form of a part's name that two parts may not share in one workspace:
 * trimmed, inner spaces collapsed, accents and case dropped. "Filtre à huile"
 * and " filtre a  HUILE" are one part. The API stores it beside the name
 * (`inventory_items.name_key`, unique per workspace) and searches it, so the
 * search and the duplicate rule can never disagree.
 */
export function inventoryItemNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

export const inventoryItemName = z.string().trim().min(1).max(INVENTORY_ITEM_NAME_MAX);

/** Never negative; null on an update clears it. Unused until low-stock alerts. */
export const inventoryMinimumQuantity = z.number().int().min(0).max(1_000_000_000);

/**
 * `create-inventory-item.v1`: one part, active. Technicien may create one from
 * the receipt, issue and count forms (#753), so the command is a fact that
 * queues offline; the client mints `id` so the form can select the new part
 * before the server answers.
 */
export const createInventoryItemPayload = z.strictObject({
  id: z.uuid(),
  name: inventoryItemName,
  unit: z.enum(INVENTORY_UNITS),
  /** The code of an active category of kind PART_CATEGORY. */
  categoryCode: z.string().min(1).max(40).optional(),
  minimumQuantity: inventoryMinimumQuantity.optional(),
});

/**
 * `update-inventory-item.v1`: the whole editable state of a part, against the
 * version on screen (`expectedVersion` is required). A plain edit with audit
 * (ADR-0008). `active: false` deactivates it: never deleted, hidden from
 * pickers, history kept, reactivated with `active: true`.
 */
export const updateInventoryItemPayload = z.strictObject({
  itemId: z.uuid(),
  name: inventoryItemName,
  unit: z.enum(INVENTORY_UNITS),
  categoryCode: z.string().min(1).max(40).nullable(),
  minimumQuantity: inventoryMinimumQuantity.nullable(),
  active: z.boolean(),
});

export const createInventoryItemCommand = z.strictObject({
  name: z.literal("create-inventory-item"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: createInventoryItemPayload,
});

export const updateInventoryItemCommand = z.strictObject({
  name: z.literal("update-inventory-item"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: updateInventoryItemPayload,
});

export type CreateInventoryItemPayload = z.infer<typeof createInventoryItemPayload>;
export type UpdateInventoryItemPayload = z.infer<typeof updateInventoryItemPayload>;
export type CreateInventoryItemCommand = z.infer<typeof createInventoryItemCommand>;
export type UpdateInventoryItemCommand = z.infer<typeof updateInventoryItemCommand>;
