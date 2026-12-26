import {
  approveStockCountPayload,
  countStockPayload,
  countStockPayloadV2,
  rejectStockCountPayload,
  type ApproveStockCountPayload,
  type CommandWarningCode,
  type CountStockPayload,
  type CountStockPayloadV2,
  type RejectStockCountPayload,
} from "@routiq/contracts";
import { adjustStock } from "@routiq/domain";
import { and, eq } from "drizzle-orm";
import { branches, inventoryItems, stockCounts, stockLocations, stockMovements } from "../db/schema.js";
import { isModuleEnabled } from "../modules/registry.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { isStockCountStale } from "../reads/stock-counts.js";
import { workspaceTimezone } from "../reads/workspace-day.js";
import { writeAllocationEntry } from "./allocation-entry.js";
import { branchIdsByCode, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type CommandOutcomeChild,
  type Tx,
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
  STOCK_ADJUSTMENT_CATEGORY,
  STOCK_PURCHASE_CATEGORY,
  valuate,
  writeValueCorrection,
} from "./stock-receipts.js";

type CountRow = typeof stockCounts.$inferSelect;

function countState(row: CountRow): Record<string, unknown> {
  return {
    id: row.id,
    itemId: row.itemId,
    locationId: row.locationId,
    countedQuantity: row.countedQuantity,
    systemQuantity: row.systemQuantity,
    bucketRowVersion: row.bucketRowVersion,
    reasonCode: row.reasonCode,
    reasonText: row.reasonText,
    status: row.status,
    countedByPrincipalId: row.countedByPrincipalId,
    countedByRole: row.countedByRole,
    decidedByPrincipalId: row.decidedByPrincipalId,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    rejectedReason: row.rejectedReason,
    adjustmentMovementId: row.adjustmentMovementId,
    rowVersion: row.rowVersion,
  };
}

/**
 * `count-stock` (docs/specs/stock.md, #759). What an Administrateur or a
 * Technicien counted of one part in the default store of a branch, with the
 * system quantity at that moment (read under the bucket's lock). A count
 * that differs waits SUBMITTED and must say why (STOCK_COUNT_REASON_REQUIRED
 * otherwise); the balance does not move until it is approved. A count equal
 * to the system is stored APPROVED at once unless zero units still carry value.
 *
 * A count equal to the system also brings a store that holds units worth less
 * than nothing back to 0, at once: the shelf is what the system says, so there
 * is no difference for anybody to approve.
 *
 * Owner decision (#843, 2026-12-17): the count also keeps the
 * balance's `row_version`, read under the same lock, so approval can tell
 * whether the store moved since the count.
 *
 * v2 names the quantity its form showed, and is refused with STOCK_COUNT_STALE
 * before any write when the store holds another one.
 */
function countStockCommand<P extends CountStockPayload & { shownQuantity?: number | undefined }>(config: {
  version: 1 | 2;
  payloadSchema: CommandDefinition<P>["payloadSchema"];
}): CommandDefinition<P> {
  return {
    name: "count-stock",
    version: config.version,
    module: "INVENTORY",
    allowedRoles: ["ADMIN", "TECHNICIAN"],
    payloadSchema: config.payloadSchema,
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
      const { branch, warnings: branchWarnings } = await resolveTargetBranch(tx, ctx, envelope, payload.branchCode);
      const warnings = new Set<CommandWarningCode>(branchWarnings);
      const children: CommandOutcomeChild[] = [];
      const location = await ensureDefaultStockLocation(tx, ctx, envelope, branch.id);

      // Under the bucket's lock, so the system quantity stored is the one no
      // concurrent movement of this part in this store is changing.
      const bucketRow = await lockBucket(tx, ctx, envelope.commandId, item.id, location.id);
      const systemQuantity = Number(bucketRow.qtyOnHand);
      if (payload.shownQuantity !== undefined && payload.shownQuantity !== systemQuantity) {
        throw new CommandError(409, "STOCK_COUNT_STALE", {
          systemQuantity: payload.shownQuantity,
          onHandQuantity: systemQuantity,
        });
      }
      const quantityMatches = payload.countedQuantity === systemQuantity;
      const valueOnly = quantityMatches && systemQuantity === 0 && bucketRow.totalValueMinor !== 0n;
      const matches = quantityMatches && !valueOnly;
      if (!quantityMatches && payload.reasonCode === undefined) {
        throw new CommandError(422, "STOCK_COUNT_REASON_REQUIRED", { systemQuantity });
      }

      const now = new Date();
      let adjustmentMovementId: string | null = null;
      if (matches && bucketRow.totalValueMinor < 0n) {
        const repaired = valuate(() => adjustStock(bucketOf(bucketRow), BigInt(systemQuantity)));
        await saveBucket(tx, ctx, bucketRow, repaired.bucket);
        const correction = await postValueCorrection(
          tx,
          ctx,
          envelope,
          {
            itemId: item.id,
            locationId: location.id,
            economicDate: currentBusinessDate(now, await workspaceTimezone(tx, ctx.workspaceId)),
            correctionMinor: repaired.valueDeltaMinor,
          },
          { warnings, children },
        );
        adjustmentMovementId = await writeValueCorrection(tx, ctx, envelope, correction, { countId: payload.countId });
      }
      const [count] = await tx
        .insert(stockCounts)
        .values({
          id: payload.countId,
          workspaceId: ctx.workspaceId,
          itemId: item.id,
          locationId: location.id,
          countedQuantity: payload.countedQuantity,
          systemQuantity,
          bucketRowVersion: bucketRow.rowVersion,
          reasonCode: valueOnly ? "VALUE_CORRECTION" : quantityMatches ? null : (payload.reasonCode ?? null),
          reasonText: quantityMatches ? null : (payload.reasonText ?? null),
          status: matches ? "APPROVED" : "SUBMITTED",
          countedByPrincipalId: ctx.principalId,
          countedByRole: ctx.role,
          decidedAt: matches ? now : null,
          adjustmentMovementId,
          createdByCommandId: envelope.commandId,
        })
        .returning();
      if (!count) throw new Error("stock_counts insert returned no row");

      await appendAuditEvent(tx, ctx, envelope, {
        eventType: matches ? "stock_count.matched" : "stock_count.submitted",
        entityType: "stock_count",
        entityId: count.id,
        afterState: countState(count),
        changedFields: ["countedQuantity", "systemQuantity", "bucketRowVersion", "reasonCode", "reasonText", "status", ...(adjustmentMovementId === null ? [] : ["adjustmentMovementId"])],
      });

      return {
        recordId: count.id,
        rowVersion: count.rowVersion,
        recordStatus: count.status,
        warnings: [...warnings],
        ...(children.length === 0 ? {} : { children }),
      };
    },
  };
}

/** The count, locked for the transaction, with the branch of its store. */
async function lockCount(tx: Tx, ctx: CommandContext, countId: string) {
  const [row] = await tx
    .select({ count: stockCounts, branchId: stockLocations.branchId, branchCode: branches.code })
    .from(stockCounts)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockCounts.workspaceId), eq(stockLocations.id, stockCounts.locationId)),
    )
    .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
    .where(and(eq(stockCounts.workspaceId, ctx.workspaceId), eq(stockCounts.id, countId)))
    .for("update", { of: stockCounts })
    .limit(1);
  return row;
}

/** The count's maker is whoever counted. */
async function counter(tx: Tx, ctx: CommandContext, payload: { countId: string }): Promise<string | undefined> {
  return (await lockCount(tx, ctx, payload.countId))?.count.countedByPrincipalId;
}

const countBranch = {
  kind: "branches" as const,
  async resolve(tx: Tx, ctx: CommandContext, payload: { countId: string }) {
    const found = await lockCount(tx, ctx, payload.countId);
    return found === undefined ? [] : [found.branchId];
  },
};

/**
 * A waiting count, at the version the decider saw, that this decider may
 * decide. The counter never decides (the dispatcher's maker check, before
 * this). Direction decides only a count an Administrateur made (Proposed 3):
 * an Administrateur's count would otherwise wait for a second Administrateur
 * the branch may not have; any other count is the Administrateur's.
 */
async function loadPending(
  tx: Tx,
  ctx: CommandContext,
  envelope: Parameters<typeof checkOptimisticVersion>[0],
  countId: string,
  to: "APPROVED" | "REJECTED",
) {
  const found = await lockCount(tx, ctx, countId);
  if (found === undefined) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "stock_count", referenceId: countId });
  }
  checkOptimisticVersion(envelope, found.count.rowVersion);
  if (found.count.status !== "SUBMITTED") {
    throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: found.count.status, to });
  }
  if (ctx.role === "DIRECTOR" && found.count.countedByRole !== "ADMIN") {
    throw new CommandError(403, "STOCK_COUNT_ADMIN_DECIDES", { countedByRole: found.count.countedByRole });
  }
  return found;
}

/**
 * `approve-stock-count.v1` (docs/specs/stock.md, #759). Sets the store's
 * quantity to what was counted: one ADJUSTMENT movement (#29, `adjustStock`),
 * priced at the store's current average; a count of 0 sets the value to
 * exactly 0. The count's reason goes on the movement.
 *
 * Stale counts (#843, owner decision 2026-12-17): when the store's balance
 * has moved since the count, even by moves that net to zero (its `row_version` differs from the one
 * the count kept), approval is refused with 409 STOCK_COUNT_STALE before
 * anything is written. Applying the count anyway would overwrite the
 * movements made in between. A count with no recorded version (made before
 * migration 0060) is refused the same way, because it cannot be checked. The
 * count stays SUBMITTED; the decider rejects it and someone counts again. So
 * an approved count always moves the store by exactly `counted − system`.
 *
 * The value moves with one allocation entry on the count's branch:
 * `−valueDelta` in STOCK_ADJUSTMENT and `+valueDelta` in STOCK_PURCHASE,
 * where `valueDelta` is the signed change of the store's value. Shrinkage
 * (valueDelta < 0) is a positive cost in "Écarts d'inventaire" and takes the
 * value out of the store; found stock is the reverse. A difference worth 0
 * writes no entry.
 */
const approveStockCountCommand: CommandDefinition<ApproveStockCountPayload> = {
  name: "approve-stock-count",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: approveStockCountPayload,
  branchAuthorization: countBranch,
  maker: counter,

  async execute(tx, ctx, envelope, payload) {
    const { count, branchCode } = await loadPending(tx, ctx, envelope, payload.countId, "APPROVED");
    // INVENTORY requires FINANCE (module-manifest.ts): the adjustment's value goes to the books.
    if (!(await isModuleEnabled(tx, ctx.workspaceId, "FINANCE"))) {
      throw new CommandError(403, "MODULE_DISABLED", { module: "FINANCE" });
    }
    const [item] = await tx
      .select({ name: inventoryItems.name })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.id, count.itemId)))
      .limit(1);

    const bucketRow = await lockBucket(tx, ctx, envelope.commandId, count.itemId, count.locationId);
    // #843: checked under the bucket's lock and before any write,
    // so no movement can slip in between the check and the adjustment.
    if (isStockCountStale(count.bucketRowVersion, bucketRow.rowVersion)) {
      throw new CommandError(409, "STOCK_COUNT_STALE", {
        systemQuantity: count.systemQuantity,
        onHandQuantity: Number(bucketRow.qtyOnHand),
        versionRecorded: count.bucketRowVersion !== null,
      });
    }
    const adjustment = valuate(() => adjustStock(bucketOf(bucketRow), BigInt(count.countedQuantity)));

    const warnings = new Set<CommandWarningCode>();
    const children: CommandOutcomeChild[] = [];
    let movementId: string | null = null;
    if (adjustment.deltaQty !== 0n || adjustment.valueDeltaMinor !== 0n) {
      const bucketVersion = await saveBucket(tx, ctx, bucketRow, adjustment.bucket);
      const economicDate = currentBusinessDate(new Date(), await workspaceTimezone(tx, ctx.workspaceId));
      let entryId: string | null = null;
      if (adjustment.valueDeltaMinor !== 0n) {
        const { branch, warnings: branchWarnings } = await resolveTargetBranch(tx, ctx, envelope, branchCode);
        for (const warning of branchWarnings) warnings.add(warning);
        const entry = await writeAllocationEntry(tx, ctx, envelope, {
          entryId: payload.entryId,
          branch,
          economicDate,
          description: adjustment.deltaQty === 0n ? (item?.name ?? "") : `${item?.name ?? ""} × ${adjustment.deltaQty > 0n ? "+" : ""}${adjustment.deltaQty}`,
          lines: [
            { categoryCode: STOCK_ADJUSTMENT_CATEGORY, amountMinor: -adjustment.valueDeltaMinor },
            { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: adjustment.valueDeltaMinor },
          ],
        });
        entryId = entry.entryId;
        for (const warning of entry.warnings) warnings.add(warning);
        children.push({ entityType: "financial_entry", id: entry.entryId, status: "POSTED", warnings: entry.warnings });
      }

      const [movement] = await tx
        .insert(stockMovements)
        .values({
          id: payload.movementId,
          workspaceId: ctx.workspaceId,
          movementNumber: await nextStockMovementNumber(tx, ctx),
          kind: "ADJUSTMENT",
          itemId: count.itemId,
          locationId: count.locationId,
          quantity: Number(adjustment.deltaQty),
          valueMinor: adjustment.valueDeltaMinor,
          currency: "XAF",
          economicDate,
          flags: [],
          financialEntryId: entryId,
          // The count needed a reason to differ, so this is set; the fallback
          // only satisfies the type.
          reasonCode: count.reasonCode ?? "OTHER",
          reasonText: count.reasonText,
          createdByCommandId: envelope.commandId,
        })
        .returning();
      if (!movement) throw new Error("stock_movements insert returned no row");
      movementId = movement.id;

      await appendAuditEvent(tx, ctx, envelope, {
        eventType: "stock_movement.adjusted",
        entityType: "stock_movement",
        entityId: movement.id,
        afterState: {
          ...movementState(movement),
          countId: count.id,
          bucket: bucketState(adjustment.bucket, bucketVersion),
        },
        changedFields: ["kind", "quantity", "valueMinor", "reasonCode", "bucket"],
      });
    }

    const rowVersion = count.rowVersion + 1;
    const decidedAt = new Date();
    const [approved] = await tx
      .update(stockCounts)
      .set({
        status: "APPROVED",
        decidedByPrincipalId: ctx.principalId,
        decidedAt,
        decisionNote: payload.note ?? null,
        adjustmentMovementId: movementId,
        rowVersion,
      })
      .where(and(eq(stockCounts.workspaceId, ctx.workspaceId), eq(stockCounts.id, count.id)))
      .returning();
    if (!approved) throw new Error("stock_counts update returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "stock_count.approved",
      entityType: "stock_count",
      entityId: count.id,
      beforeState: countState(count),
      afterState: { ...countState(approved), onHandAtApproval: Number(bucketRow.qtyOnHand) },
      changedFields: ["status", "decidedByPrincipalId", "decidedAt", "decisionNote", "adjustmentMovementId", "rowVersion"],
    });

    return {
      recordId: count.id,
      rowVersion,
      recordStatus: "APPROVED",
      warnings: [...warnings],
      children,
    };
  },
};

/** `reject-stock-count.v1`: the count is refused with a reason; the balance is not touched. */
const rejectStockCountCommand: CommandDefinition<RejectStockCountPayload> = {
  name: "reject-stock-count",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: rejectStockCountPayload,
  branchAuthorization: countBranch,
  maker: counter,

  async execute(tx, ctx, envelope, payload) {
    const { count } = await loadPending(tx, ctx, envelope, payload.countId, "REJECTED");
    const rowVersion = count.rowVersion + 1;
    const [rejected] = await tx
      .update(stockCounts)
      .set({
        status: "REJECTED",
        decidedByPrincipalId: ctx.principalId,
        decidedAt: new Date(),
        rejectedReason: payload.reason,
        rowVersion,
      })
      .where(and(eq(stockCounts.workspaceId, ctx.workspaceId), eq(stockCounts.id, count.id)))
      .returning();
    if (!rejected) throw new Error("stock_counts update returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "stock_count.rejected",
      entityType: "stock_count",
      entityId: count.id,
      beforeState: countState(count),
      afterState: countState(rejected),
      changedFields: ["status", "decidedByPrincipalId", "decidedAt", "rejectedReason", "rowVersion"],
    });

    return { recordId: count.id, rowVersion, recordStatus: "REJECTED", warnings: [] };
  },
};

registerCommand(countStockCommand<CountStockPayloadV2>({ version: 2, payloadSchema: countStockPayloadV2 }));
// v1, frozen: the count without the quantity its form showed. Kept for older clients.
registerCommand(countStockCommand<CountStockPayload>({ version: 1, payloadSchema: countStockPayload }));
registerCommand(approveStockCountCommand);
registerCommand(rejectStockCountCommand);
