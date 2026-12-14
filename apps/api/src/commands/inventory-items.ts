import {
  createInventoryItemPayload,
  inventoryItemNameKey,
  updateInventoryItemPayload,
  type CreateInventoryItemPayload,
  type UpdateInventoryItemPayload,
} from "@routiq/contracts";
import { and, eq, ne } from "drizzle-orm";
import { categories, inventoryItems, stockMovements } from "../db/schema.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";

type InventoryItemRow = typeof inventoryItems.$inferSelect;

const STATE_FIELDS = ["name", "unit", "categoryId", "minimumQuantity", "active"] as const;

function itemState(row: InventoryItemRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    unit: row.unit,
    categoryId: row.categoryId,
    minimumQuantity: row.minimumQuantity,
    active: row.active,
    rowVersion: row.rowVersion,
  };
}

/**
 * A part's category, named by code: an active category of kind PART_CATEGORY
 * in this workspace, or the one the part already has (`keptCategoryId`), even
 * if it was deactivated since. Anything else is not found.
 */
async function partCategoryId(
  tx: Tx,
  ctx: CommandContext,
  code: string,
  keptCategoryId?: string | null,
): Promise<string> {
  const [row] = await tx
    .select({ id: categories.id, active: categories.active })
    .from(categories)
    .where(
      and(
        eq(categories.workspaceId, ctx.workspaceId),
        eq(categories.kind, "PART_CATEGORY"),
        eq(categories.code, code),
      ),
    )
    .limit(1);
  // A deactivated category is offered to no new part, but a part that already
  // has it keeps it through an edit of anything else (#819 review).
  if (row === undefined || (!row.active && row.id !== keptCategoryId)) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "category", referenceId: code });
  }
  return row.id;
}

/**
 * Two parts of one workspace never share a name, compared trimmed and without
 * case or accents. A pre-check for the readable code; the unique index
 * `inventory_items_ws_name_key_uq` stays the race backstop (the dispatcher
 * maps it to the same code).
 */
async function refuseTakenName(tx: Tx, ctx: CommandContext, nameKey: string, exceptId?: string): Promise<void> {
  const conditions = [eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.nameKey, nameKey)];
  if (exceptId !== undefined) conditions.push(ne(inventoryItems.id, exceptId));
  const [taken] = await tx
    .select({ id: inventoryItems.id, name: inventoryItems.name })
    .from(inventoryItems)
    .where(and(...conditions))
    .limit(1);
  if (taken !== undefined) {
    throw new CommandError(409, "INVENTORY_ITEM_NAME_TAKEN", { itemId: taken.id, name: taken.name });
  }
}

/**
 * Whether a part's unit may still change: only while it has no stock movement
 * (docs/specs/stock.md). Its balances were counted in its unit, so a part that
 * was ever received, issued or counted keeps it.
 */
async function unitMayChange(tx: Tx, ctx: CommandContext, itemId: string): Promise<boolean> {
  const [movement] = await tx
    .select({ id: stockMovements.id })
    .from(stockMovements)
    .where(and(eq(stockMovements.workspaceId, ctx.workspaceId), eq(stockMovements.itemId, itemId)))
    .limit(1);
  return movement === undefined;
}

const createInventoryItem: CommandDefinition<CreateInventoryItemPayload> = {
  name: "create-inventory-item",
  version: 1,
  module: "INVENTORY",
  // Technicien creates a part from the receipt, issue and count forms (#753).
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: createInventoryItemPayload,
  // A part belongs to the workspace; every magasin stocks the same parts.
  branchAuthorization: { kind: "workspace" },

  async execute(tx, ctx, envelope, payload) {
    const nameKey = inventoryItemNameKey(payload.name);
    await refuseTakenName(tx, ctx, nameKey);
    const categoryId =
      payload.categoryCode === undefined ? null : await partCategoryId(tx, ctx, payload.categoryCode);

    const [row] = await tx
      .insert(inventoryItems)
      .values({
        id: payload.id,
        workspaceId: ctx.workspaceId,
        name: payload.name,
        nameKey,
        categoryId,
        unit: payload.unit,
        minimumQuantity: payload.minimumQuantity ?? null,
        active: true,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!row) throw new Error("inventory_items insert returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "inventory_item.created",
      entityType: "inventory_item",
      entityId: row.id,
      afterState: itemState(row),
      changedFields: [...STATE_FIELDS],
    });

    return { recordId: row.id, rowVersion: row.rowVersion };
  },
};

const updateInventoryItem: CommandDefinition<UpdateInventoryItemPayload> = {
  name: "update-inventory-item",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: updateInventoryItemPayload,
  branchAuthorization: { kind: "workspace" },

  async execute(tx, ctx, envelope, payload) {
    const [before] = await tx
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.id, payload.itemId)))
      .for("update")
      .limit(1);
    if (before === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "inventory_item", referenceId: payload.itemId });
    }
    // A plain edit of every field at once: it would overwrite a concurrent
    // edit, so the version on screen is required.
    checkOptimisticVersion(envelope, before.rowVersion);

    const nameKey = inventoryItemNameKey(payload.name);
    if (nameKey !== before.nameKey) await refuseTakenName(tx, ctx, nameKey, before.id);
    const categoryId =
      payload.categoryCode === null
        ? null
        : await partCategoryId(tx, ctx, payload.categoryCode, before.categoryId);
    if (payload.unit !== before.unit && !(await unitMayChange(tx, ctx, before.id))) {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { field: "unit", reason: "HAS_MOVEMENTS" });
    }

    const after = {
      name: payload.name,
      nameKey,
      unit: payload.unit,
      categoryId,
      minimumQuantity: payload.minimumQuantity,
      active: payload.active,
    };
    const changedFields = STATE_FIELDS.filter((field) => after[field] !== before[field]);

    const [row] = await tx
      .update(inventoryItems)
      .set({ ...after, rowVersion: before.rowVersion + 1 })
      .where(eq(inventoryItems.id, before.id))
      .returning();
    if (!row) throw new Error("inventory_items update returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "inventory_item.updated",
      entityType: "inventory_item",
      entityId: row.id,
      beforeState: itemState(before),
      afterState: itemState(row),
      changedFields: [...changedFields, "rowVersion"],
    });

    return { recordId: row.id, rowVersion: row.rowVersion };
  },
};

registerCommand(createInventoryItem);
registerCommand(updateInventoryItem);
