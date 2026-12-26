import {
  approveTransferOrderPayload,
  cancelTransferOrderPayload,
  confirmTransferArrivalPayload,
  dispatchTransferPayload,
  rejectTransferOrderPayload,
  settleTransferDiscrepancyPayload,
  submitTransferOrderPayload,
  type ApproveTransferOrderPayload,
  type CancelTransferOrderPayload,
  type CommandEnvelope,
  type CommandWarningCode,
  type ConfirmTransferArrivalPayload,
  type DispatchTransferPayload,
  type RejectTransferOrderPayload,
  type SettleTransferDiscrepancyPayload,
  type SubmitTransferOrderPayload,
  type TransferOrderStatus,
} from "@routiq/contracts";
import { carriedShare, issueStock, receiveStock } from "@routiq/domain";
import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import {
  branches,
  stockMovements,
  transferConfirmationLines,
  transferConfirmations,
  transferDispatchLines,
  transferOrderLines,
  transferOrders,
  transferSettlements,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { isModuleEnabled } from "../modules/registry.js";
import { writeAllocationEntry } from "./allocation-entry.js";
import { branchIdsByCode, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type CommandExecuteResult,
  type CommandOutcomeChild,
  type Tx,
} from "./dispatcher.js";
import { nextStockMovementNumber, nextTransferOrderNumber } from "./numbering.js";
import { requireActiveItems } from "./purchase-orders.js";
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
  type PostedValueCorrection,
} from "./stock-receipts.js";

/** Store value that went from one branch to another; it sums to 0 over the company. */
export const STOCK_TRANSFER_CATEGORY = "STOCK_TRANSFER";

type TransferRow = typeof transferOrders.$inferSelect;
/** A line, with the value its units left at: null until some did. */
type LineRow = typeof transferOrderLines.$inferSelect & { carriedValueMinor: bigint | null };

function transferState(transfer: TransferRow): Record<string, unknown> {
  return {
    id: transfer.id,
    transferNumber: transfer.transferNumber,
    requesterPrincipalId: transfer.requesterPrincipalId,
    sourceBranchId: transfer.sourceBranchId,
    sourceStoreId: transfer.sourceStoreId,
    destinationBranchId: transfer.destinationBranchId,
    destinationStoreId: transfer.destinationStoreId,
    approved: transfer.approved,
    decidedByPrincipalId: transfer.decidedByPrincipalId,
    decidedAt: transfer.decidedAt?.toISOString() ?? null,
    decisionNote: transfer.decisionNote,
    cancelledAt: transfer.cancelledAt?.toISOString() ?? null,
    cancelledByPrincipalId: transfer.cancelledByPrincipalId,
    cancelReason: transfer.cancelReason,
    dispatchedAt: transfer.dispatchedAt?.toISOString() ?? null,
    dispatchedByPrincipalId: transfer.dispatchedByPrincipalId,
    dispatchDate: transfer.dispatchDate,
    rowVersion: transfer.rowVersion,
  };
}

async function lockTransfer(tx: Tx, ctx: CommandContext, transferId: string): Promise<TransferRow | undefined> {
  const [row] = await tx
    .select()
    .from(transferOrders)
    .where(and(eq(transferOrders.workspaceId, ctx.workspaceId), eq(transferOrders.id, transferId)))
    .for("update")
    .limit(1);
  return row;
}

async function requireTransfer(tx: Tx, ctx: CommandContext, transferId: string): Promise<TransferRow> {
  const transfer = await lockTransfer(tx, ctx, transferId);
  if (transfer === undefined) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "transfer_order", referenceId: transferId });
  }
  return transfer;
}

/** Where a transfer stands before anything is known of its units in transit. */
function stageOf(transfer: TransferRow): Exclude<TransferOrderStatus, "COMPLETE"> {
  if (transfer.cancelledAt !== null) return "CANCELLED";
  if (transfer.approved === null) return "WAITING_APPROVAL";
  if (!transfer.approved) return "REJECTED";
  return transfer.dispatchedAt === null ? "APPROVED" : "IN_TRANSIT";
}

function requireStage(transfer: TransferRow, allowed: readonly TransferOrderStatus[], to: string): void {
  const from = stageOf(transfer);
  if (!allowed.includes(from)) throw new CommandError(409, "INVALID_STATE_TRANSITION", { from, to });
}

function holdsBranch(ctx: CommandContext, branchId: string): boolean {
  return ctx.branchScope === "ALL" || ctx.branchScope.includes(branchId);
}

/** One end is enough: the ends the caller holds, or both when they hold neither, which refuses them. */
function eitherEnd(ctx: CommandContext, ends: readonly string[]): string[] {
  const held = ends.filter((id) => holdsBranch(ctx, id));
  return held.length > 0 ? held : [...ends];
}

function authorizeOn(ends: (ctx: CommandContext, transfer: TransferRow) => string[]) {
  return {
    kind: "branches" as const,
    async resolve(tx: Tx, ctx: CommandContext, payload: { transferId: string }) {
      const transfer = await lockTransfer(tx, ctx, payload.transferId);
      return transfer === undefined ? [] : ends(ctx, transfer);
    },
  };
}

const sourceBranch = authorizeOn((_ctx, transfer) => [transfer.sourceBranchId]);
const destinationBranch = authorizeOn((_ctx, transfer) => [transfer.destinationBranchId]);
const eitherBranch = authorizeOn((ctx, transfer) =>
  eitherEnd(ctx, [transfer.sourceBranchId, transfer.destinationBranchId]),
);

async function branchOf(tx: Tx, ctx: CommandContext, branchId: string): Promise<{ id: string; code: string }> {
  const [branch] = await tx
    .select({ id: branches.id, code: branches.code })
    .from(branches)
    .where(and(eq(branches.workspaceId, ctx.workspaceId), eq(branches.id, branchId)))
    .limit(1);
  if (branch === undefined) throw new Error(`transfer names an unknown branch ${branchId}`);
  return branch;
}

/** The store's value sits in Money, so stock only moves between branches where Money is on. */
async function requireFinance(tx: Tx, ctx: CommandContext): Promise<void> {
  if (!(await isModuleEnabled(tx, ctx.workspaceId, "FINANCE"))) {
    throw new CommandError(403, "MODULE_DISABLED", { module: "FINANCE" });
  }
}

async function updateTransfer(
  tx: Tx,
  ctx: CommandContext,
  transfer: TransferRow,
  change: Partial<TransferRow>,
): Promise<TransferRow> {
  const [updated] = await tx
    .update(transferOrders)
    .set({ ...change, rowVersion: transfer.rowVersion + 1 })
    .where(and(eq(transferOrders.workspaceId, ctx.workspaceId), eq(transferOrders.id, transfer.id)))
    .returning();
  if (!updated) throw new Error("transfer_orders update returned no row");
  return updated;
}

/** What became of each line's units, from the movements and settlements that moved them. */
export interface LineProgress {
  dispatched: number;
  confirmed: number;
  settled: number;
  inTransit: number;
}

export async function transferProgress(
  tx: Tx | TenantTx,
  workspaceId: string,
  transferId: string,
): Promise<Map<string, LineProgress>> {
  const ofLine = sql`${transferOrderLines.workspaceId} = ${stockMovements.workspaceId} and ${stockMovements.transferOrderLineId} = ${transferOrderLines.id}`;
  const rows = await tx
    .select({
      lineId: transferOrderLines.id,
      dispatched: sql<number>`(
        select coalesce(-sum(${stockMovements.quantity}), 0)::int from ${stockMovements}
        where ${ofLine} and ${stockMovements.kind} = 'TRANSFER_OUT'
      )`,
      confirmed: sql<number>`(
        select coalesce(sum(${stockMovements.quantity}), 0)::int from ${stockMovements}
        where ${ofLine} and ${stockMovements.kind} = 'TRANSFER_IN'
          and ${stockMovements.locationId} = ${transferOrders.destinationStoreId}
      )`,
      settled: sql<number>`(
        select coalesce(sum(${transferSettlements.quantity}), 0)::int from ${transferSettlements}
        where ${transferSettlements.workspaceId} = ${transferOrderLines.workspaceId}
          and ${transferSettlements.transferLineId} = ${transferOrderLines.id}
      )`,
    })
    .from(transferOrderLines)
    .innerJoin(
      transferOrders,
      and(eq(transferOrders.workspaceId, transferOrderLines.workspaceId), eq(transferOrders.id, transferOrderLines.transferId)),
    )
    .where(and(eq(transferOrderLines.workspaceId, workspaceId), eq(transferOrderLines.transferId, transferId)));
  return new Map(
    rows.map(({ lineId, dispatched, confirmed, settled }) => [
      lineId,
      { dispatched, confirmed, settled, inTransit: dispatched - confirmed - settled },
    ]),
  );
}

function isComplete(progress: ReadonlyMap<string, LineProgress>): boolean {
  return [...progress.values()].every((line) => line.inTransit === 0);
}

async function linesByKey(tx: Tx, ctx: CommandContext, transferId: string): Promise<(lineKey: string) => LineRow> {
  const lines = await tx
    .select({ line: transferOrderLines, carriedValueMinor: sql<string | null>`-${stockMovements.valueMinor}` })
    .from(transferOrderLines)
    .leftJoin(
      stockMovements,
      and(
        eq(stockMovements.workspaceId, transferOrderLines.workspaceId),
        eq(stockMovements.transferOrderLineId, transferOrderLines.id),
        eq(stockMovements.kind, "TRANSFER_OUT"),
      ),
    )
    .where(and(eq(transferOrderLines.workspaceId, ctx.workspaceId), eq(transferOrderLines.transferId, transferId)))
    .orderBy(asc(transferOrderLines.lineNo));
  const byKey = new Map(
    lines.map(({ line, carriedValueMinor }) => [
      line.lineKey,
      { ...line, carriedValueMinor: carriedValueMinor === null ? null : BigInt(carriedValueMinor) },
    ]),
  );
  return (lineKey) => {
    const line = byKey.get(lineKey);
    if (line === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "transfer_order_line", referenceId: lineKey });
    }
    return line;
  };
}

function progressOf(progress: ReadonlyMap<string, LineProgress>, line: LineRow): LineProgress {
  const found = progress.get(line.id);
  if (found === undefined) throw new Error(`transfer line ${line.id} has no progress`);
  return found;
}

/** The value `quantity` more units of the line take out of transit. */
function shareOf(line: LineRow, { dispatched, inTransit }: LineProgress, quantity: number): bigint {
  if (line.carriedValueMinor === null) throw new Error(`transfer line ${line.id} was dispatched without a value`);
  return carriedShare(
    { qty: BigInt(dispatched), valueMinor: line.carriedValueMinor, accountedQty: BigInt(dispatched - inTransit) },
    BigInt(quantity),
  );
}

/** Buckets are locked in item order, so two transfers of the same items cannot wait on each other. */
function inItemOrder<Moved extends { line: Pick<LineRow, "itemId"> }>(moved: readonly Moved[]): Moved[] {
  return [...moved].sort((a, b) => (a.line.itemId < b.line.itemId ? -1 : a.line.itemId > b.line.itemId ? 1 : 0));
}

/**
 * Units of each item that open transfers hold in a store: asked for or
 * approved, and not dispatched. They still count in the store's balance, and
 * the workshop may still use them.
 *
 * Between transfers that already exist the first asked comes first: for one of
 * them, only the approved ones and those asked for before it hold units, so
 * two waiting transfers never block each other.
 */
export async function heldForTransfers(
  tx: Tx | TenantTx,
  workspaceId: string,
  storeId: string,
  itemIds: readonly string[],
  transfer?: Pick<TransferRow, "id" | "transferNumber">,
): Promise<ReadonlyMap<string, number>> {
  const rows = await tx
    .select({ itemId: transferOrderLines.itemId, units: sql<number>`sum(${transferOrderLines.quantity})::int` })
    .from(transferOrderLines)
    .innerJoin(
      transferOrders,
      and(eq(transferOrders.workspaceId, transferOrderLines.workspaceId), eq(transferOrders.id, transferOrderLines.transferId)),
    )
    .where(
      and(
        eq(transferOrderLines.workspaceId, workspaceId),
        inArray(transferOrderLines.itemId, [...itemIds]),
        eq(transferOrders.sourceStoreId, storeId),
        isNull(transferOrders.cancelledAt),
        isNull(transferOrders.dispatchedAt),
        or(isNull(transferOrders.approved), eq(transferOrders.approved, true)),
        transfer === undefined
          ? undefined
          : and(
              ne(transferOrders.id, transfer.id),
              or(eq(transferOrders.approved, true), lt(transferOrders.transferNumber, transfer.transferNumber)),
            ),
      ),
    )
    .groupBy(transferOrderLines.itemId);
  return new Map(rows.map(({ itemId, units }) => [itemId, units]));
}

/** What a store can give a transfer: what it holds, less what other transfers hold there. */
export function availableToTransfer(onHand: number, held: number): number {
  return Math.max(0, onHand - held);
}

/**
 * Refuses lines the source store cannot give. The buckets are locked first, so
 * two transfers asked for at once are counted one after the other.
 */
async function requireAvailable(
  tx: Tx,
  ctx: CommandContext,
  commandId: string,
  storeId: string,
  lines: readonly Pick<LineRow, "itemId" | "quantity">[],
  transfer?: TransferRow,
): Promise<void> {
  const onHand = new Map<string, number>();
  for (const { line } of inItemOrder(lines.map((line) => ({ line })))) {
    onHand.set(line.itemId, Number(bucketOf(await lockBucket(tx, ctx, commandId, line.itemId, storeId)).qtyOnHand));
  }
  const held = await heldForTransfers(tx, ctx.workspaceId, storeId, [...onHand.keys()], transfer);
  for (const { itemId, quantity } of lines) {
    const available = availableToTransfer(onHand.get(itemId) ?? 0, held.get(itemId) ?? 0);
    if (quantity > available) {
      throw new CommandError(409, "TRANSFER_OVER_AVAILABLE", { itemId, requested: quantity, available });
    }
  }
}

interface MovementRequest {
  id: string;
  line: LineRow;
  storeId: string;
  economicDate: string;
  bucketRow: Awaited<ReturnType<typeof lockBucket>>;
  next: ReturnType<typeof bucketOf>;
  financialEntryId: string | null;
}

async function writeMovement(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  move: MovementRequest & { kind: "TRANSFER_OUT" | "TRANSFER_IN"; quantity: number; valueMinor: bigint },
): Promise<void> {
  const bucketVersion = await saveBucket(tx, ctx, move.bucketRow, move.next);
  const [movement] = await tx
    .insert(stockMovements)
    .values({
      id: move.id,
      workspaceId: ctx.workspaceId,
      movementNumber: await nextStockMovementNumber(tx, ctx),
      kind: move.kind,
      itemId: move.line.itemId,
      locationId: move.storeId,
      quantity: move.quantity,
      valueMinor: move.valueMinor,
      currency: "XAF",
      economicDate: move.economicDate,
      flags: [],
      financialEntryId: move.financialEntryId,
      transferOrderLineId: move.line.id,
      createdByCommandId: envelope.commandId,
    })
    .returning();
  if (!movement) throw new Error("stock_movements insert returned no row");
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: move.kind === "TRANSFER_OUT" ? "stock_movement.transferred_out" : "stock_movement.transferred_in",
    entityType: "stock_movement",
    entityId: movement.id,
    afterState: { ...movementState(movement), bucket: bucketState(move.next, bucketVersion) },
    changedFields: ["kind", "quantity", "valueMinor", "bucket"],
  });
}

interface Intake extends Pick<MovementRequest, "bucketRow" | "next"> {
  correction: PostedValueCorrection | null;
}

/** Locks the bucket the units enter and posts what their arrival corrects, before a movement takes a number. */
async function prepareIntake(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  move: Pick<MovementRequest, "line" | "storeId" | "economicDate"> & { quantity: number; valueMinor: bigint },
  outcome: { warnings: Set<CommandWarningCode>; children: CommandOutcomeChild[] },
): Promise<Intake> {
  const bucketRow = await lockBucket(tx, ctx, envelope.commandId, move.line.itemId, move.storeId);
  const arrival = valuate(() => receiveStock(bucketOf(bucketRow), BigInt(move.quantity), move.valueMinor));
  const correction = await postValueCorrection(
    tx,
    ctx,
    envelope,
    {
      itemId: move.line.itemId,
      locationId: move.storeId,
      economicDate: move.economicDate,
      correctionMinor: arrival.correctionMinor,
    },
    outcome,
  );
  return { bucketRow, next: arrival.bucket, correction };
}

async function takeIn(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  { correction, ...move }: MovementRequest & Intake & { quantity: number; valueMinor: bigint },
): Promise<void> {
  await writeMovement(tx, ctx, envelope, { ...move, kind: "TRANSFER_IN" });
  await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: move.id });
}

function transferLabel(transfer: TransferRow): string {
  return `BT-${String(transfer.transferNumber).padStart(4, "0")}`;
}

/**
 * `submit-transfer-order.v1` (docs/specs/stock-management.md). Somebody at
 * either end asks for what the source store can give; it always waits for a
 * second person, of the source branch, and moves nothing.
 */
const submitTransferOrderCommand: CommandDefinition<SubmitTransferOrderPayload> = {
  name: "submit-transfer-order",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: submitTransferOrderPayload,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      return eitherEnd(ctx, await branchIdsByCode(tx, ctx, [payload.sourceBranchCode, payload.destinationBranchCode]));
    },
  },
  approvalMode: "SUBMIT",
  async approvalContext(_tx, _ctx, payload) {
    return { branchCode: payload.sourceBranchCode, amountMinor: 0n, requiresReview: true };
  },

  async execute(tx, ctx, envelope, payload) {
    const existing = await lockTransfer(tx, ctx, payload.transferId);
    if (existing !== undefined) {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: stageOf(existing), to: "WAITING_APPROVAL" });
    }
    await requireActiveItems(tx, ctx, payload.lines.map((line) => line.itemId));
    const source = await resolveTargetBranch(tx, ctx, envelope, payload.sourceBranchCode);
    const destination = await resolveTargetBranch(tx, ctx, envelope, payload.destinationBranchCode);
    const sourceStore = await ensureDefaultStockLocation(tx, ctx, envelope, source.branch.id);
    const destinationStore = await ensureDefaultStockLocation(tx, ctx, envelope, destination.branch.id);
    await requireAvailable(tx, ctx, envelope.commandId, sourceStore.id, payload.lines);

    const [transfer] = await tx
      .insert(transferOrders)
      .values({
        id: payload.transferId,
        workspaceId: ctx.workspaceId,
        transferNumber: await nextTransferOrderNumber(tx, ctx),
        requesterPrincipalId: ctx.principalId,
        sourceBranchId: source.branch.id,
        sourceStoreId: sourceStore.id,
        destinationBranchId: destination.branch.id,
        destinationStoreId: destinationStore.id,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!transfer) throw new Error("transfer_orders insert returned no row");
    await tx.insert(transferOrderLines).values(
      payload.lines.map((line, index) => ({
        workspaceId: ctx.workspaceId,
        transferId: transfer.id,
        lineKey: line.lineKey,
        lineNo: index + 1,
        itemId: line.itemId,
        quantity: line.quantity,
        createdByCommandId: envelope.commandId,
      })),
    );
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "transfer_order.submitted",
      entityType: "transfer_order",
      entityId: transfer.id,
      afterState: { ...transferState(transfer), lines: payload.lines },
      changedFields: ["lines"],
    });
    return {
      recordId: transfer.id,
      rowVersion: transfer.rowVersion,
      recordStatus: "WAITING_APPROVAL",
      warnings: [...new Set([...source.warnings, ...destination.warnings])],
    };
  },
};

async function requester(tx: Tx, ctx: CommandContext, payload: { transferId: string }): Promise<string | undefined> {
  return (await lockTransfer(tx, ctx, payload.transferId))?.requesterPrincipalId;
}

async function decide(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  transferId: string,
  decision: { approved: boolean; decisionNote: string | null },
): Promise<CommandExecuteResult> {
  const transfer = await requireTransfer(tx, ctx, transferId);
  checkOptimisticVersion(envelope, transfer.rowVersion);
  const to = decision.approved ? "APPROVED" : "REJECTED";
  requireStage(transfer, ["WAITING_APPROVAL"], to);
  if (decision.approved) {
    const lines = await tx
      .select({ itemId: transferOrderLines.itemId, quantity: transferOrderLines.quantity })
      .from(transferOrderLines)
      .where(and(eq(transferOrderLines.workspaceId, ctx.workspaceId), eq(transferOrderLines.transferId, transfer.id)))
      .orderBy(asc(transferOrderLines.lineNo));
    await requireAvailable(tx, ctx, envelope.commandId, transfer.sourceStoreId, lines, transfer);
  }
  const decided = await updateTransfer(tx, ctx, transfer, {
    ...decision,
    decidedByPrincipalId: ctx.principalId,
    decidedAt: new Date(),
  });
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: decision.approved ? "transfer_order.approved" : "transfer_order.rejected",
    entityType: "transfer_order",
    entityId: transfer.id,
    beforeState: transferState(transfer),
    afterState: transferState(decided),
    changedFields: ["approved", "decidedByPrincipalId", "decidedAt", "decisionNote", "rowVersion"],
  });
  return { recordId: transfer.id, rowVersion: decided.rowVersion, recordStatus: to, warnings: [] };
}

/**
 * `approve-transfer-order.v1`: the source branch gives its stock, if it still
 * has it: the workshop may have used some since the request. The dispatcher
 * refuses the requester.
 */
const approveTransferOrderCommand: CommandDefinition<ApproveTransferOrderPayload> = {
  name: "approve-transfer-order",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: approveTransferOrderPayload,
  branchAuthorization: sourceBranch,
  maker: requester,
  execute: (tx, ctx, envelope, payload) =>
    decide(tx, ctx, envelope, payload.transferId, { approved: true, decisionNote: payload.note ?? null }),
};

/** `reject-transfer-order.v1`: refused with a reason, for good; the requester asks again with a new one. */
const rejectTransferOrderCommand: CommandDefinition<RejectTransferOrderPayload> = {
  name: "reject-transfer-order",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: rejectTransferOrderPayload,
  branchAuthorization: sourceBranch,
  maker: requester,
  execute: (tx, ctx, envelope, payload) =>
    decide(tx, ctx, envelope, payload.transferId, { approved: false, decisionNote: payload.reason }),
};

/** `cancel-transfer-order.v1`: before anything left, by whoever asked or a manager of the source branch. */
const cancelTransferOrderCommand: CommandDefinition<CancelTransferOrderPayload> = {
  name: "cancel-transfer-order",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: cancelTransferOrderPayload,
  branchAuthorization: eitherBranch,

  async execute(tx, ctx, envelope, payload) {
    const transfer = await requireTransfer(tx, ctx, payload.transferId);
    checkOptimisticVersion(envelope, transfer.rowVersion);
    const managesSource = ctx.role !== "TECHNICIAN" && holdsBranch(ctx, transfer.sourceBranchId);
    if (transfer.requesterPrincipalId !== ctx.principalId && !managesSource) {
      throw new CommandError(403, "TRANSFER_NOT_REQUESTER");
    }
    requireStage(transfer, ["WAITING_APPROVAL", "APPROVED"], "CANCELLED");
    const cancelled = await updateTransfer(tx, ctx, transfer, {
      cancelledAt: new Date(),
      cancelledByPrincipalId: ctx.principalId,
      cancelReason: payload.reason,
    });
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "transfer_order.cancelled",
      entityType: "transfer_order",
      entityId: transfer.id,
      beforeState: transferState(transfer),
      afterState: transferState(cancelled),
      changedFields: ["cancelledAt", "cancelledByPrincipalId", "cancelReason", "rowVersion"],
    });
    return { recordId: transfer.id, rowVersion: cancelled.rowVersion, recordStatus: "CANCELLED", warnings: [] };
  },
};

/**
 * `dispatch-transfer.v1`: the one dispatch. What was loaded leaves, all of it,
 * or nothing does: more than was approved, or than the books hold under the
 * bucket's lock, is refused, so a transfer never takes a store below zero and
 * never leaves units behind unnoticed. Its value travels with the units and
 * reaches Money when they arrive.
 */
const dispatchTransferCommand: CommandDefinition<DispatchTransferPayload> = {
  name: "dispatch-transfer",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: dispatchTransferPayload,
  branchAuthorization: sourceBranch,

  async execute(tx, ctx, envelope, payload) {
    await requireFinance(tx, ctx);
    const transfer = await requireTransfer(tx, ctx, payload.transferId);
    requireStage(transfer, ["APPROVED"], "IN_TRANSIT");
    const lineOf = await linesByKey(tx, ctx, transfer.id);
    // Every bucket is locked here, in item order and before any number is
    // drawn, as an issue or a delivery does, so a dispatch never holds a number
    // that whoever holds one of these buckets waits for.
    const counted: (DispatchTransferPayload["lines"][number] & {
      line: LineRow;
      bucketRow: Awaited<ReturnType<typeof lockBucket>>;
    })[] = [];
    for (const moved of inItemOrder(payload.lines.map((moved) => ({ ...moved, line: lineOf(moved.lineKey) })))) {
      const bucketRow = await lockBucket(tx, ctx, envelope.commandId, moved.line.itemId, transfer.sourceStoreId);
      const onHand = Number(bucketOf(bucketRow).qtyOnHand);
      if (moved.quantity > Math.min(moved.line.quantity, onHand)) {
        throw new CommandError(409, "TRANSFER_DISPATCH_OVER_LIMIT", {
          itemId: moved.line.itemId,
          loaded: moved.quantity,
          approved: moved.line.quantity,
          onHand,
        });
      }
      counted.push({ ...moved, bucketRow });
    }

    const warnings = new Set<CommandWarningCode>();
    const children: CommandOutcomeChild[] = [];
    const loaded = [];
    for (const moved of counted) {
      const issue = valuate(() => issueStock(bucketOf(moved.bucketRow), BigInt(moved.quantity)));
      const correction = await postValueCorrection(
        tx,
        ctx,
        envelope,
        {
          itemId: moved.line.itemId,
          locationId: transfer.sourceStoreId,
          economicDate: payload.economicDate,
          correctionMinor: issue.correctionMinor,
        },
        { warnings, children },
      );
      loaded.push({ ...moved, issue, correction });
    }

    const sent: { lineKey: string; quantity: number; valueMinor: number }[] = [];
    for (const { line, movementId, quantity, bucketRow, issue, correction } of loaded) {
      await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: movementId });
      await writeMovement(tx, ctx, envelope, {
        id: movementId,
        kind: "TRANSFER_OUT",
        line,
        storeId: transfer.sourceStoreId,
        economicDate: payload.economicDate,
        quantity: -quantity,
        valueMinor: -issue.costMinor,
        financialEntryId: null,
        bucketRow,
        next: issue.bucket,
      });
      await tx.insert(transferDispatchLines).values({
        workspaceId: ctx.workspaceId,
        transferLineId: line.id,
        movementId,
        excessQty: 0,
        createdByCommandId: envelope.commandId,
      });
      sent.push({ lineKey: line.lineKey, quantity, valueMinor: Number(issue.costMinor) });
    }

    const dispatched = await updateTransfer(tx, ctx, transfer, {
      dispatchedAt: new Date(),
      dispatchedByPrincipalId: ctx.principalId,
      dispatchDate: payload.economicDate,
    });
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "transfer_order.dispatched",
      entityType: "transfer_order",
      entityId: transfer.id,
      beforeState: transferState(transfer),
      afterState: { ...transferState(dispatched), dispatched: sent },
      changedFields: ["dispatchedAt", "dispatchedByPrincipalId", "dispatchDate", "lines", "rowVersion"],
    });
    return {
      recordId: transfer.id,
      rowVersion: dispatched.rowVersion,
      recordStatus: "IN_TRANSIT",
      warnings: [...warnings],
      children,
    };
  },
};

/**
 * `confirm-transfer-arrival.v1`: the destination counts what came, and whoever
 * sent it does not. The units enter the store at their share of the carried
 * value, and Money moves that value from one branch to the other in two
 * entries, since an entry belongs to one branch.
 */
const confirmTransferArrivalCommand: CommandDefinition<ConfirmTransferArrivalPayload> = {
  name: "confirm-transfer-arrival",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: confirmTransferArrivalPayload,
  branchAuthorization: destinationBranch,
  async maker(tx, ctx, payload) {
    return (await lockTransfer(tx, ctx, payload.transferId))?.dispatchedByPrincipalId ?? undefined;
  },

  async execute(tx, ctx, envelope, payload) {
    await requireFinance(tx, ctx);
    // Locked for the transaction, so two arrivals of one transfer queue here
    // and the second counts what the first took in.
    const transfer = await requireTransfer(tx, ctx, payload.transferId);
    requireStage(transfer, ["IN_TRANSIT"], "CONFIRMED");
    const lineOf = await linesByKey(tx, ctx, transfer.id);
    const before = await transferProgress(tx, ctx.workspaceId, transfer.id);

    const warnings = new Set<CommandWarningCode>();
    const arrived = inItemOrder(
      payload.lines.map(({ lineKey, movementId, quantity: counted }) => {
        const line = lineOf(lineKey);
        const progress = progressOf(before, line);
        const quantity = Math.min(counted, progress.inTransit);
        if (counted > quantity) warnings.add("TRANSFER_ARRIVAL_OVER_DISPATCH");
        return {
          line,
          movementId,
          quantity,
          excessQuantity: counted - quantity,
          valueMinor: quantity === 0 ? 0n : shareOf(line, progress, quantity),
        };
      }),
    );

    // Before any number is drawn, as an issue or a delivery does, so an arrival
    // never holds a number that whoever holds one of these buckets waits for.
    for (const { line, quantity } of arrived) {
      if (quantity > 0) await lockBucket(tx, ctx, envelope.commandId, line.itemId, transfer.destinationStoreId);
    }

    const totalMinor = arrived.reduce((sum, { valueMinor }) => sum + valueMinor, 0n);
    const children: CommandOutcomeChild[] = [];
    let entries: { source: string; destination: string } | null = null;
    if (totalMinor > 0n) {
      const post = async (entryId: string, branchId: string, purchaseMinor: bigint) => {
        const entry = await writeAllocationEntry(tx, ctx, envelope, {
          entryId,
          branch: await branchOf(tx, ctx, branchId),
          economicDate: payload.economicDate,
          description: transferLabel(transfer),
          lines: [
            { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: purchaseMinor },
            { categoryCode: STOCK_TRANSFER_CATEGORY, amountMinor: -purchaseMinor },
          ],
        });
        for (const warning of entry.warnings) warnings.add(warning);
        return entry;
      };
      const atSource = () => post(payload.sourceEntryId, transfer.sourceBranchId, -totalMinor);
      const atDestination = () => post(payload.destinationEntryId, transfer.destinationBranchId, totalMinor);
      // Each entry holds its branch's number, so the two branches are taken in
      // one order whichever way the goods go: arrivals of two transfers in
      // opposite directions would otherwise wait for each other.
      const sourceFirst = transfer.sourceBranchId < transfer.destinationBranchId;
      const first = await (sourceFirst ? atSource : atDestination)();
      const second = await (sourceFirst ? atDestination : atSource)();
      const [source, destination] = sourceFirst ? [first, second] : [second, first];
      entries = { source: source.entryId, destination: destination.entryId };
      for (const { entryId, warnings: raised } of [source, destination]) {
        children.push({ entityType: "financial_entry", id: entryId, status: "POSTED", warnings: raised });
      }
    }
    const intakes = new Map<string, Intake>();
    for (const { line, movementId, quantity, valueMinor } of arrived) {
      if (quantity === 0) continue;
      const move = { line, storeId: transfer.destinationStoreId, economicDate: payload.economicDate, quantity, valueMinor };
      intakes.set(movementId, await prepareIntake(tx, ctx, envelope, move, { warnings, children }));
    }

    await tx.insert(transferConfirmations).values({
      id: payload.confirmationId,
      workspaceId: ctx.workspaceId,
      transferId: transfer.id,
      confirmedByPrincipalId: ctx.principalId,
      economicDate: payload.economicDate,
      sourceEntryId: entries?.source ?? null,
      destinationEntryId: entries?.destination ?? null,
      createdByCommandId: envelope.commandId,
    });
    for (const { line, movementId, quantity, excessQuantity, valueMinor } of arrived) {
      const intake = intakes.get(movementId);
      if (intake !== undefined) {
        await takeIn(tx, ctx, envelope, {
          ...intake,
          id: movementId,
          line,
          storeId: transfer.destinationStoreId,
          economicDate: payload.economicDate,
          quantity,
          valueMinor,
          financialEntryId: entries?.destination ?? null,
        });
      }
      await tx.insert(transferConfirmationLines).values({
        workspaceId: ctx.workspaceId,
        confirmationId: payload.confirmationId,
        transferLineId: line.id,
        movementId: quantity > 0 ? movementId : null,
        excessQty: excessQuantity,
        createdByCommandId: envelope.commandId,
      });
    }

    const { rowVersion } = await updateTransfer(tx, ctx, transfer, {});
    const status = isComplete(await transferProgress(tx, ctx.workspaceId, transfer.id)) ? "COMPLETE" : "IN_TRANSIT";
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "transfer_order.arrival_confirmed",
      entityType: "transfer_order",
      entityId: transfer.id,
      afterState: {
        confirmationId: payload.confirmationId,
        economicDate: payload.economicDate,
        sourceEntryId: entries?.source ?? null,
        destinationEntryId: entries?.destination ?? null,
        arrived: arrived.map(({ line, quantity, excessQuantity, valueMinor }) => ({
          lineKey: line.lineKey,
          quantity,
          excessQuantity,
          valueMinor: Number(valueMinor),
        })),
        status,
        rowVersion,
      },
      changedFields: ["confirmations", "rowVersion"],
    });
    return { recordId: payload.confirmationId, rowVersion, recordStatus: status, warnings: [...warnings], children };
  },
};

async function tookPart(tx: Tx, ctx: CommandContext, transfer: TransferRow): Promise<boolean> {
  if (transfer.dispatchedByPrincipalId === ctx.principalId) return true;
  const [confirmed] = await tx
    .select({ id: transferConfirmations.id })
    .from(transferConfirmations)
    .where(
      and(
        eq(transferConfirmations.workspaceId, ctx.workspaceId),
        eq(transferConfirmations.transferId, transfer.id),
        eq(transferConfirmations.confirmedByPrincipalId, ctx.principalId),
      ),
    )
    .limit(1);
  return confirmed !== undefined;
}

/**
 * `settle-transfer-discrepancy.v1`: what became of units that never arrived,
 * said by somebody who handled neither end. Units found again go back into the
 * source store; a loss is the source branch's, since the value never left it in
 * Money.
 */
const settleTransferDiscrepancyCommand: CommandDefinition<SettleTransferDiscrepancyPayload> = {
  name: "settle-transfer-discrepancy",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: settleTransferDiscrepancyPayload,
  branchAuthorization: sourceBranch,

  async execute(tx, ctx, envelope, payload) {
    await requireFinance(tx, ctx);
    const transfer = await requireTransfer(tx, ctx, payload.transferId);
    requireStage(transfer, ["IN_TRANSIT"], "SETTLED");
    if (await tookPart(tx, ctx, transfer)) throw new CommandError(403, "TRANSFER_SETTLER_TOOK_PART");
    const line = (await linesByKey(tx, ctx, transfer.id))(payload.lineKey);
    const progress = progressOf(await transferProgress(tx, ctx.workspaceId, transfer.id), line);
    if (payload.quantity > progress.inTransit) {
      throw new CommandError(409, "TRANSFER_SETTLEMENT_OVER_TRANSIT", { inTransit: progress.inTransit });
    }
    const valueMinor = shareOf(line, progress, payload.quantity);

    const back = payload.outcome === "BACK_AT_SOURCE";
    const children: CommandOutcomeChild[] = [];
    const warnings = new Set<CommandWarningCode>();
    let entryId: string | null = null;
    if (back) {
      const move = {
        line,
        storeId: transfer.sourceStoreId,
        economicDate: payload.economicDate,
        quantity: payload.quantity,
        valueMinor,
      };
      const intake = await prepareIntake(tx, ctx, envelope, move, { warnings, children });
      await takeIn(tx, ctx, envelope, { ...move, ...intake, id: payload.movementId, financialEntryId: null });
    } else if (valueMinor > 0n) {
      const entry = await writeAllocationEntry(tx, ctx, envelope, {
        entryId: payload.entryId,
        branch: await branchOf(tx, ctx, transfer.sourceBranchId),
        economicDate: payload.economicDate,
        description: `${transferLabel(transfer)} · ${payload.reason}`,
        lines: [
          { categoryCode: STOCK_ADJUSTMENT_CATEGORY, amountMinor: valueMinor },
          { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: -valueMinor },
        ],
      });
      entryId = entry.entryId;
      for (const warning of entry.warnings) warnings.add(warning);
      children.push({ entityType: "financial_entry", id: entryId, status: "POSTED", warnings: entry.warnings });
    }
    await tx.insert(transferSettlements).values({
      id: payload.settlementId,
      workspaceId: ctx.workspaceId,
      transferId: transfer.id,
      transferLineId: line.id,
      outcome: payload.outcome,
      quantity: payload.quantity,
      valueMinor,
      reason: payload.reason,
      settledByPrincipalId: ctx.principalId,
      economicDate: payload.economicDate,
      movementId: back ? payload.movementId : null,
      entryId,
      createdByCommandId: envelope.commandId,
    });

    const { rowVersion } = await updateTransfer(tx, ctx, transfer, {});
    const status = isComplete(await transferProgress(tx, ctx.workspaceId, transfer.id)) ? "COMPLETE" : "IN_TRANSIT";
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "transfer_order.discrepancy_settled",
      entityType: "transfer_order",
      entityId: transfer.id,
      afterState: {
        settlementId: payload.settlementId,
        lineKey: line.lineKey,
        outcome: payload.outcome,
        quantity: payload.quantity,
        valueMinor: Number(valueMinor),
        reason: payload.reason,
        economicDate: payload.economicDate,
        entryId,
        status,
        rowVersion,
      },
      changedFields: ["settlements", "rowVersion"],
    });
    return { recordId: payload.settlementId, rowVersion, recordStatus: status, warnings: [...warnings], children };
  },
};

registerCommand(submitTransferOrderCommand);
registerCommand(approveTransferOrderCommand);
registerCommand(rejectTransferOrderCommand);
registerCommand(cancelTransferOrderCommand);
registerCommand(dispatchTransferCommand);
registerCommand(confirmTransferArrivalCommand);
registerCommand(settleTransferDiscrepancyCommand);
