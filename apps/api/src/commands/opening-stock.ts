import {
  OPENING_STOCK_REASON,
  recordOpeningStockPayload,
  type CommandWarningCode,
  type RecordOpeningStockPayload,
} from "@routiq/contracts";
import { receiveStock } from "@routiq/domain";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { inventoryItems, stockLocations, stockMovements } from "../db/schema.js";
import { branchIdsByCode, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandDefinition,
  type CommandOutcomeChild,
} from "./dispatcher.js";
import { nextStockMovementNumber } from "./numbering.js";
import { ensureDefaultStockLocation } from "./stock-locations.js";
import {
  bucketOf,
  bucketState,
  lockBucket,
  movementState,
  postValueCorrection,
  saveBucket,
  valuate,
  writeValueCorrection,
} from "./stock-receipts.js";

/** What a store received and kept: a receipt taken back leaves the store as if it never came. */
export function stillInStore(workspaceId: string): SQL | undefined {
  return and(
    eq(stockMovements.workspaceId, workspaceId),
    sql`${stockMovements.reversesMovementId} is null`,
    sql`not exists (select 1 from ${stockMovements} back where back.workspace_id = ${stockMovements.workspaceId} and back.reverses_movement_id = ${stockMovements.id})`,
  );
}

/**
 * `record-opening-stock.v1` (docs/specs/stock.md, owner decision 2026-12-15
 * on Proposed 4). Parts already on the shelf at go-live enter the branch's
 * default store through a RECEIPT movement marked `OPENING_STOCK`, at
 * quantity × unit price, with the bucket updated the same way a receipt
 * updates it (`receiveStock`). It writes nothing in Money: those parts were
 * paid for before ROUTIQ, so `financial_entry_id` stays null and there is no
 * supplier (`stock_movements_opening_ck`). A later issue still moves their
 * cost from the store (STOCK_PURCHASE) to the vehicle (PARTS) like any part.
 * On a store already below zero the shortfall closes at the opening price, and
 * that value correction is the one thing it posts.
 *
 * reverse-stock-receipt takes it back at its own value; with no invoice, it
 * reverses only the stock.
 */
const recordOpeningStockCommand: CommandDefinition<RecordOpeningStockPayload> = {
  name: "record-opening-stock",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: recordOpeningStockPayload,
  branchAuthorization: {
    kind: "branches",
    resolve: (tx, ctx, payload) => branchIdsByCode(tx, ctx, [payload.branchCode]),
  },

  async execute(tx, ctx, envelope, payload) {
    const [item] = await tx
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.id, payload.itemId)))
      .limit(1);
    if (item === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "inventory_item", referenceId: payload.itemId });
    }

    const { branch } = await resolveTargetBranch(tx, ctx, envelope, payload.branchCode);
    const location = await ensureDefaultStockLocation(tx, ctx, envelope, branch.id);
    const totalMinor = payload.quantity * payload.unitPriceMinor;

    const bucketRow = await lockBucket(tx, ctx, envelope.commandId, item.id, location.id);
    // An import was confirmed before this row is saved (ADR-0021). The bucket's lock makes a receipt that came first visible here.
    if (envelope.origin === "CSV_IMPORT") {
      const [held] = await tx
        .select({ id: stockMovements.id })
        .from(stockMovements)
        .innerJoin(stockLocations, and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)))
        .where(and(stillInStore(ctx.workspaceId), eq(stockMovements.itemId, item.id), eq(stockLocations.branchId, branch.id)))
        .limit(1);
      if (held !== undefined) throw new CommandError(409, "STOCK_ALREADY_IN_STORE");
    }
    const arrival = valuate(() => receiveStock(bucketOf(bucketRow), BigInt(payload.quantity), BigInt(totalMinor)));
    const bucketVersion = await saveBucket(tx, ctx, bucketRow, arrival.bucket);
    const warnings = new Set<CommandWarningCode>();
    const children: CommandOutcomeChild[] = [];
    const correction = await postValueCorrection(
      tx,
      ctx,
      envelope,
      {
        itemId: item.id,
        locationId: location.id,
        economicDate: payload.economicDate,
        correctionMinor: arrival.correctionMinor,
      },
      { warnings, children },
    );

    const [movement] = await tx
      .insert(stockMovements)
      .values({
        id: payload.movementId,
        workspaceId: ctx.workspaceId,
        movementNumber: await nextStockMovementNumber(tx, ctx),
        kind: "RECEIPT",
        itemId: item.id,
        locationId: location.id,
        quantity: payload.quantity,
        valueMinor: BigInt(totalMinor),
        currency: "XAF",
        economicDate: payload.economicDate,
        flags: [],
        financialEntryId: null,
        supplierName: null,
        reasonCode: OPENING_STOCK_REASON,
        reasonText: payload.note ?? null,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!movement) throw new Error("stock_movements insert returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "stock_movement.opening_recorded",
      entityType: "stock_movement",
      entityId: movement.id,
      afterState: {
        ...movementState(movement),
        unitPriceMinor: payload.unitPriceMinor,
        bucket: bucketState(arrival.bucket, bucketVersion),
      },
      changedFields: ["kind", "quantity", "valueMinor", "reasonCode", "bucket"],
    });
    await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: movement.id });

    return { recordId: movement.id, rowVersion: 1, recordStatus: "RECEIVED", warnings: [...warnings], children };
  },
};

registerCommand(recordOpeningStockCommand);
