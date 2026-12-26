import {
  issueStockPayload,
  returnStockPayload,
  type CommandWarningCode,
  type IssueStockPayload,
  type ReturnStockPayload,
  type StockMovementFlag,
} from "@routiq/contracts";
import { issueStock, returnStock } from "@routiq/domain";
import { and, eq, sql } from "drizzle-orm";
import { assets, branches, inventoryItems, stockLocations, stockMovements, workOrders } from "../db/schema.js";
import { isModuleEnabled } from "../modules/registry.js";
import { writeAllocationEntry, type AllocationLine } from "./allocation-entry.js";
import { assetBranchIds, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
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
  STOCK_PURCHASE_CATEGORY,
  valuate,
  writeValueCorrection,
} from "./stock-receipts.js";

/** Where an issued part's cost lands on the vehicle (docs/specs/stock.md, "How money moves"). */
export const PARTS_CATEGORY = "PARTS";

const TERMINAL_ASSET_STATUSES = new Set(["SOLD", "RETIRED", "WRITTEN_OFF"]);

/** INVENTORY requires FINANCE (module-manifest.ts): the allocation entry needs the books. */
async function requireFinance(tx: Tx, ctx: CommandContext): Promise<void> {
  if (!(await isModuleEnabled(tx, ctx.workspaceId, "FINANCE"))) {
    throw new CommandError(403, "MODULE_DISABLED", { module: "FINANCE" });
  }
}

/** The work order an issue names, with its vehicle and the vehicle's branch. */
async function loadWorkOrder(tx: Tx, ctx: CommandContext, workOrderId: string) {
  const [row] = await tx
    .select({
      id: workOrders.id,
      status: workOrders.status,
      assetId: workOrders.assetId,
      branchId: assets.branchId,
    })
    .from(workOrders)
    .innerJoin(assets, and(eq(assets.workspaceId, workOrders.workspaceId), eq(assets.id, workOrders.assetId)))
    .where(and(eq(workOrders.workspaceId, ctx.workspaceId), eq(workOrders.id, workOrderId)))
    .limit(1);
  return row;
}

/**
 * The vehicle the parts go to, and the work order when there is one: a work
 * order's vehicle is the issue's vehicle. Only an APPROVED order (the work in
 * progress) takes parts; every other state is WORK_ORDER_NOT_OPEN, and a part
 * fitted after the close is issued to the vehicle.
 */
async function resolveIssueTarget(tx: Tx, ctx: CommandContext, payload: IssueStockPayload) {
  let assetId: string;
  let workOrderId: string | null = null;
  if (payload.workOrderId !== undefined) {
    // Issuing to a work order shows only while Maintenance is on; straight to
    // a vehicle works without it.
    if (!(await isModuleEnabled(tx, ctx.workspaceId, "MAINTENANCE"))) {
      throw new CommandError(403, "MODULE_DISABLED", { module: "MAINTENANCE" });
    }
    const workOrder = await loadWorkOrder(tx, ctx, payload.workOrderId);
    if (workOrder === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "workOrder", referenceId: payload.workOrderId });
    }
    if (workOrder.status !== "APPROVED") {
      throw new CommandError(409, "WORK_ORDER_NOT_OPEN", { workOrderId: workOrder.id, status: workOrder.status });
    }
    assetId = workOrder.assetId;
    workOrderId = workOrder.id;
  } else {
    assetId = payload.assetId!;
  }

  const [asset] = await tx
    .select({
      id: assets.id,
      lifecycleStatus: assets.lifecycleStatus,
      branchId: assets.branchId,
      branchCode: branches.code,
    })
    .from(assets)
    .innerJoin(branches, and(eq(branches.workspaceId, assets.workspaceId), eq(branches.id, assets.branchId)))
    .where(and(eq(assets.workspaceId, ctx.workspaceId), eq(assets.id, assetId)))
    .limit(1);
  if (asset === undefined) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "asset", referenceId: assetId });
  }
  // The dispatcher refuses a terminal vehicle named in the payload; a work
  // order's vehicle is checked here, the same way (§3.4).
  if (TERMINAL_ASSET_STATUSES.has(asset.lifecycleStatus)) {
    throw new CommandError(409, "ASSET_NOT_OPERATIONAL", { assetId: asset.id, lifecycleStatus: asset.lifecycleStatus });
  }
  return { asset, workOrderId };
}

/**
 * `issue-stock.v1` (docs/specs/stock.md, #758). Parts that left the store of
 * the vehicle's branch: the ISSUE movement at the store's weighted average
 * (`issueStock`), the bucket, and, when the cost is above 0, one allocation
 * entry moving that cost from the store to the vehicle (+cost on the vehicle
 * and its work order in PARTS, −cost on the branch in STOCK_PURCHASE). Over
 * the balance it warns and saves: the movement is flagged NEGATIVE_BALANCE.
 */
const issueStockCommand: CommandDefinition<IssueStockPayload> = {
  name: "issue-stock",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: issueStockPayload,
  operationalAssetId: (payload) => payload.assetId,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      if (payload.assetId !== undefined) return assetBranchIds(tx, ctx, [payload.assetId]);
      const workOrder = await loadWorkOrder(tx, ctx, payload.workOrderId!);
      return workOrder === undefined ? [] : [workOrder.branchId];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    await requireFinance(tx, ctx);
    const [item] = await tx
      .select({ id: inventoryItems.id, name: inventoryItems.name })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.id, payload.itemId)))
      .limit(1);
    if (item === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "inventory_item", referenceId: payload.itemId });
    }

    const { asset, workOrderId } = await resolveIssueTarget(tx, ctx, payload);
    const { branch, warnings: branchWarnings } = await resolveTargetBranch(tx, ctx, envelope, asset.branchCode);
    const location = await ensureDefaultStockLocation(tx, ctx, envelope, branch.id);

    const bucketRow = await lockBucket(tx, ctx, envelope.commandId, item.id, location.id);
    const issued = valuate(() => issueStock(bucketOf(bucketRow), BigInt(payload.quantity)));
    const bucketVersion = await saveBucket(tx, ctx, bucketRow, issued.bucket);

    const warnings = new Set<CommandWarningCode>(branchWarnings);
    const children: CommandOutcomeChild[] = [];
    let entryId: string | null = null;
    // A movement worth 0 (a part never priced) writes no entry: the zero-value rule.
    if (issued.costMinor !== 0n) {
      const lines: AllocationLine[] = [
        { categoryCode: PARTS_CATEGORY, amountMinor: issued.costMinor, assetId: asset.id, workOrderId: workOrderId ?? undefined },
        { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: -issued.costMinor },
      ];
      const entry = await writeAllocationEntry(tx, ctx, envelope, {
        entryId: payload.entryId,
        branch,
        economicDate: payload.economicDate,
        description: `${item.name} × ${payload.quantity}`,
        lines,
      });
      entryId = entry.entryId;
      for (const warning of entry.warnings) warnings.add(warning);
      children.push({ entityType: "financial_entry", id: entry.entryId, status: "POSTED", warnings: entry.warnings });
    }
    const flags: StockMovementFlag[] = issued.negativeBalance ? ["NEGATIVE_BALANCE"] : [];
    if (issued.negativeBalance) warnings.add("STOCK_NEGATIVE_BALANCE");
    const correction = await postValueCorrection(
      tx,
      ctx,
      envelope,
      {
        itemId: item.id,
        locationId: location.id,
        economicDate: payload.economicDate,
        correctionMinor: issued.correctionMinor,
      },
      { warnings, children },
    );
    await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: payload.movementId });

    const [movement] = await tx
      .insert(stockMovements)
      .values({
        id: payload.movementId,
        workspaceId: ctx.workspaceId,
        movementNumber: await nextStockMovementNumber(tx, ctx),
        kind: "ISSUE",
        itemId: item.id,
        locationId: location.id,
        quantity: -payload.quantity,
        valueMinor: -issued.costMinor,
        currency: "XAF",
        economicDate: payload.economicDate,
        flags,
        financialEntryId: entryId,
        assetId: asset.id,
        workOrderId,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!movement) throw new Error("stock_movements insert returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "stock_movement.issued",
      entityType: "stock_movement",
      entityId: movement.id,
      afterState: {
        ...movementState(movement),
        assetId: movement.assetId,
        workOrderId: movement.workOrderId,
        bucket: bucketState(issued.bucket, bucketVersion),
      },
      changedFields: ["kind", "quantity", "valueMinor", "assetId", "workOrderId", "flags", "bucket"],
    });

    return {
      recordId: movement.id,
      rowVersion: 1,
      recordStatus: "ISSUED",
      warnings: [...warnings],
      children,
    };
  },
};

/** The issue a return names, with the branch of its store. */
async function loadIssue(tx: Tx, ctx: CommandContext, movementId: string) {
  const [row] = await tx
    .select({ movement: stockMovements, branchId: stockLocations.branchId, branchCode: branches.code })
    .from(stockMovements)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
    )
    .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
    .where(and(eq(stockMovements.workspaceId, ctx.workspaceId), eq(stockMovements.id, movementId)))
    .limit(1);
  return row;
}

/**
 * `return-stock.v1` (docs/specs/stock.md). Parts of one issue that came back
 * to the store they left: a RETURN movement naming the issue, capped at the
 * issue's net remaining quantity (STOCK_RETURN_EXCEEDS_ISSUE), priced
 * cumulative-proportionally (`returnStock`) so the returns of a whole issue
 * give back exactly its cost. Its allocation entry reverses that share: −share
 * on the vehicle (and the work order) in PARTS, +share on the branch in
 * STOCK_PURCHASE. Like a reversal it is allowed whatever the work order's or
 * the vehicle's state now: it takes back a cost already booked.
 */
const returnStockCommand: CommandDefinition<ReturnStockPayload> = {
  name: "return-stock",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: returnStockPayload,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const issue = await loadIssue(tx, ctx, payload.issueMovementId);
      return issue === undefined ? [] : [issue.branchId];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    await requireFinance(tx, ctx);
    const found = await loadIssue(tx, ctx, payload.issueMovementId);
    if (found === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "stock_movement",
        referenceId: payload.issueMovementId,
      });
    }
    const issue = found.movement;
    if (issue.kind !== "ISSUE") {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { kind: issue.kind, to: "RETURN" });
    }
    const [item] = await tx
      .select({ name: inventoryItems.name })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.id, issue.itemId)))
      .limit(1);

    // The bucket lock serialises every movement of this part in this store,
    // so two returns of the same issue cannot both pass the cap below.
    const bucketRow = await lockBucket(tx, ctx, envelope.commandId, issue.itemId, issue.locationId);
    const [returned] = await tx
      .select({ quantity: sql<string>`coalesce(sum(${stockMovements.quantity}), 0)::text` })
      .from(stockMovements)
      .where(
        and(
          eq(stockMovements.workspaceId, ctx.workspaceId),
          eq(stockMovements.reversesMovementId, issue.id),
          eq(stockMovements.kind, "RETURN"),
        ),
      );
    const issuedQty = BigInt(-issue.quantity);
    const returnedQty = BigInt(returned?.quantity ?? "0");
    const remainingQty = issuedQty - returnedQty;
    if (BigInt(payload.quantity) > remainingQty) {
      throw new CommandError(409, "STOCK_RETURN_EXCEEDS_ISSUE", {
        issueMovementId: issue.id,
        remainingQuantity: Number(remainingQty),
      });
    }
    const back = valuate(() =>
      returnStock(
        bucketOf(bucketRow),
        { qty: issuedQty, costMinor: -issue.valueMinor, returnedQty },
        BigInt(payload.quantity),
      ),
    );
    const bucketVersion = await saveBucket(tx, ctx, bucketRow, back.bucket);

    const warnings = new Set<CommandWarningCode>();
    const children: CommandOutcomeChild[] = [];
    let entryId: string | null = null;
    if (back.valueMinor !== 0n) {
      const { branch, warnings: branchWarnings } = await resolveTargetBranch(tx, ctx, envelope, found.branchCode);
      for (const warning of branchWarnings) warnings.add(warning);
      const entry = await writeAllocationEntry(tx, ctx, envelope, {
        entryId: payload.entryId,
        branch,
        economicDate: payload.economicDate,
        description: `${item?.name ?? ""} × ${payload.quantity}`,
        lines: [
          {
            categoryCode: PARTS_CATEGORY,
            amountMinor: -back.valueMinor,
            assetId: issue.assetId ?? undefined,
            workOrderId: issue.workOrderId ?? undefined,
          },
          { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: back.valueMinor },
        ],
      });
      entryId = entry.entryId;
      for (const warning of entry.warnings) warnings.add(warning);
      children.push({ entityType: "financial_entry", id: entry.entryId, status: "POSTED", warnings: entry.warnings });
    }
    const correction = await postValueCorrection(
      tx,
      ctx,
      envelope,
      {
        itemId: issue.itemId,
        locationId: issue.locationId,
        economicDate: payload.economicDate,
        correctionMinor: back.correctionMinor,
      },
      { warnings, children },
    );

    const [movement] = await tx
      .insert(stockMovements)
      .values({
        id: payload.movementId,
        workspaceId: ctx.workspaceId,
        movementNumber: await nextStockMovementNumber(tx, ctx),
        kind: "RETURN",
        itemId: issue.itemId,
        locationId: issue.locationId,
        quantity: payload.quantity,
        valueMinor: back.valueMinor,
        currency: issue.currency,
        economicDate: payload.economicDate,
        flags: [],
        reversesMovementId: issue.id,
        financialEntryId: entryId,
        assetId: issue.assetId,
        workOrderId: issue.workOrderId,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!movement) throw new Error("stock_movements insert returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "stock_movement.returned",
      entityType: "stock_movement",
      entityId: movement.id,
      afterState: {
        ...movementState(movement),
        assetId: movement.assetId,
        workOrderId: movement.workOrderId,
        remainingQuantity: Number(back.remainingQty),
        bucket: bucketState(back.bucket, bucketVersion),
      },
      changedFields: ["kind", "quantity", "valueMinor", "reversesMovementId", "bucket"],
    });
    await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: movement.id });

    return {
      recordId: movement.id,
      rowVersion: 1,
      recordStatus: "RETURNED",
      warnings: [...warnings],
      children,
    };
  },
};

registerCommand(issueStockCommand);
registerCommand(returnStockCommand);
