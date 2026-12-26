import {
  approvePurchaseOrderPayload,
  cancelPurchaseOrderPayload,
  purchaseOrderTotal,
  rejectPurchaseOrderPayload,
  selfApprovePurchaseOrderPayload,
  submitPurchaseOrderPayload,
  type ApprovePurchaseOrderPayload,
  type CancelPurchaseOrderPayload,
  type CommandEnvelope,
  type PurchaseDecisionKind,
  type RejectPurchaseOrderPayload,
  type SelfApprovePurchaseOrderPayload,
  type SubmitPurchaseOrderPayload,
  type HistoryEventType,
} from "@routiq/contracts";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  branches,
  inventoryItems,
  purchaseOrderLines,
  purchaseOrderRevisions,
  purchaseOrders,
  purchaseReceiptLines,
  purchaseReceipts,
} from "../db/schema.js";
import { branchIdsByCode, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type CommandExecuteResult,
  type Tx,
} from "./dispatcher.js";
import { nextPurchaseOrderNumber } from "./numbering.js";
import { ensureDefaultStockLocation } from "./stock-locations.js";
import { requireActiveSupplier } from "./suppliers.js";

export type PurchaseOrderRow = typeof purchaseOrders.$inferSelect;
export type PurchaseRevisionRow = typeof purchaseOrderRevisions.$inferSelect;

function orderState(order: PurchaseOrderRow): Record<string, unknown> {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    requesterPrincipalId: order.requesterPrincipalId,
    branchId: order.branchId,
    storeId: order.storeId,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    cancelledByPrincipalId: order.cancelledByPrincipalId,
    cancelReason: order.cancelReason,
    rowVersion: order.rowVersion,
  };
}

function revisionState(revision: PurchaseRevisionRow): Record<string, unknown> {
  return {
    id: revision.id,
    orderId: revision.orderId,
    revisionNo: revision.revisionNo,
    partyId: revision.partyId,
    supplierName: revision.supplierName,
    state: revision.state,
    totalMinor: Number(revision.totalMinor),
    submittedByPrincipalId: revision.submittedByPrincipalId,
    decidedByPrincipalId: revision.decidedByPrincipalId,
    decidedAt: revision.decidedAt?.toISOString() ?? null,
    decisionKind: revision.decisionKind,
    decisionNote: revision.decisionNote,
    rejectedReason: revision.rejectedReason,
  };
}

/** The order, locked for the transaction, with its latest revision and its branch. */
export async function lockPurchaseOrder(tx: Tx, ctx: CommandContext, orderId: string) {
  const [row] = await tx
    .select({ order: purchaseOrders, branchCode: branches.code })
    .from(purchaseOrders)
    .innerJoin(branches, and(eq(branches.workspaceId, purchaseOrders.workspaceId), eq(branches.id, purchaseOrders.branchId)))
    .where(and(eq(purchaseOrders.workspaceId, ctx.workspaceId), eq(purchaseOrders.id, orderId)))
    .for("update", { of: purchaseOrders })
    .limit(1);
  if (row === undefined) return undefined;
  const [latest] = await tx
    .select()
    .from(purchaseOrderRevisions)
    .where(and(eq(purchaseOrderRevisions.workspaceId, ctx.workspaceId), eq(purchaseOrderRevisions.orderId, orderId)))
    .orderBy(desc(purchaseOrderRevisions.revisionNo))
    .limit(1);
  if (latest === undefined) throw new Error(`purchase order ${orderId} has no revision`);
  return { ...row, latest };
}

type LockedOrder = NonNullable<Awaited<ReturnType<typeof lockPurchaseOrder>>>;

export function orderNotFound(orderId: string): CommandError {
  return new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "purchase_order", referenceId: orderId });
}

export const orderBranch = {
  kind: "branches" as const,
  async resolve(tx: Tx, ctx: CommandContext, payload: { orderId: string }) {
    const found = await lockPurchaseOrder(tx, ctx, payload.orderId);
    return found === undefined ? [] : [found.order.branchId];
  },
};

/** The version's maker is whoever submitted it, not whoever first asked for the order. */
async function submitter(
  tx: Tx,
  ctx: CommandContext,
  payload: { orderId: string; revisionId: string },
): Promise<string | undefined> {
  await lockPurchaseOrder(tx, ctx, payload.orderId);
  const [revision] = await tx
    .select({ submittedByPrincipalId: purchaseOrderRevisions.submittedByPrincipalId })
    .from(purchaseOrderRevisions)
    .where(
      and(
        eq(purchaseOrderRevisions.workspaceId, ctx.workspaceId),
        eq(purchaseOrderRevisions.orderId, payload.orderId),
        eq(purchaseOrderRevisions.id, payload.revisionId),
      ),
    )
    .limit(1);
  return revision?.submittedByPrincipalId;
}

export async function bumpOrder(tx: Tx, ctx: CommandContext, order: PurchaseOrderRow): Promise<number> {
  const rowVersion = order.rowVersion + 1;
  await tx
    .update(purchaseOrders)
    .set({ rowVersion })
    .where(and(eq(purchaseOrders.workspaceId, ctx.workspaceId), eq(purchaseOrders.id, order.id)));
  return rowVersion;
}

/** What the store took of each order line, over every delivery so far. */
export async function acceptedByLine(tx: Tx, ctx: CommandContext, orderId: string): Promise<Map<string, number>> {
  const rows = await tx
    .select({ lineKey: purchaseReceiptLines.lineKey, accepted: sql<number>`sum(${purchaseReceiptLines.acceptedQty})::int` })
    .from(purchaseReceiptLines)
    .innerJoin(
      purchaseReceipts,
      and(
        eq(purchaseReceipts.workspaceId, purchaseReceiptLines.workspaceId),
        eq(purchaseReceipts.id, purchaseReceiptLines.receiptId),
      ),
    )
    .where(and(eq(purchaseReceipts.workspaceId, ctx.workspaceId), eq(purchaseReceipts.orderId, orderId)))
    .groupBy(purchaseReceiptLines.lineKey);
  return new Map(rows.map((row) => [row.lineKey, row.accepted]));
}

/** Every item is this company's and still in use, so the store can take it. */
export async function requireActiveItems(tx: Tx, ctx: CommandContext, itemIds: readonly string[]): Promise<void> {
  const wanted = [...new Set(itemIds)];
  const rows = await tx
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.workspaceId, ctx.workspaceId),
        eq(inventoryItems.active, true),
        inArray(inventoryItems.id, wanted),
      ),
    );
  const found = new Set(rows.map((row) => row.id));
  const missing = wanted.find((id) => !found.has(id));
  if (missing !== undefined) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "inventory_item", referenceId: missing });
  }
}

/**
 * `submit-purchase-order.v1` (docs/specs/stock-management.md). Stores what
 * somebody asks to buy as a waiting revision, whatever the approval decision
 * says: no amount and no role passes without a second person here (ADR-0017).
 * It moves no stock and no money.
 *
 * On an order whose latest revision was rejected it adds the corrected
 * version. Anybody who may order for that branch may correct it, so an order
 * is not stuck with a person who is away; whoever submits it becomes the maker
 * of that version.
 */
const submitPurchaseOrderCommand: CommandDefinition<SubmitPurchaseOrderPayload> = {
  name: "submit-purchase-order",
  version: 1,
  module: "PURCHASING",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: submitPurchaseOrderPayload,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const named = await branchIdsByCode(tx, ctx, [payload.branchCode]);
      const existing = await lockPurchaseOrder(tx, ctx, payload.orderId);
      return existing === undefined ? named : [...named, existing.order.branchId];
    },
  },
  approvalMode: "SUBMIT",
  async approvalContext(_tx, _ctx, payload) {
    return { branchCode: payload.branchCode, amountMinor: purchaseOrderTotal(payload.lines), requiresReview: true };
  },

  async execute(tx, ctx, envelope, payload) {
    const existing = await lockPurchaseOrder(tx, ctx, payload.orderId);
    if (existing !== undefined) {
      checkOptimisticVersion(envelope, existing.order.rowVersion);
      if (existing.order.cancelledAt !== null || existing.latest.state !== "REJECTED") {
        throw new CommandError(409, "INVALID_STATE_TRANSITION", {
          from: existing.order.cancelledAt === null ? existing.latest.state : "CANCELLED",
          to: "SUBMITTED",
        });
      }
      if (existing.branchCode !== payload.branchCode) {
        throw new CommandError(422, "PURCHASE_ORDER_BRANCH_FIXED", { branchCode: existing.branchCode });
      }
    }
    const supplier = await requireActiveSupplier(tx, ctx, payload.supplierId);
    await requireActiveItems(tx, ctx, payload.lines.map((line) => line.itemId));
    const { branch, warnings } = await resolveTargetBranch(tx, ctx, envelope, payload.branchCode);

    let order: PurchaseOrderRow;
    if (existing === undefined) {
      const store = await ensureDefaultStockLocation(tx, ctx, envelope, branch.id);
      const [created] = await tx
        .insert(purchaseOrders)
        .values({
          id: payload.orderId,
          workspaceId: ctx.workspaceId,
          orderNumber: await nextPurchaseOrderNumber(tx, ctx),
          requesterPrincipalId: ctx.principalId,
          branchId: branch.id,
          storeId: store.id,
          createdByCommandId: envelope.commandId,
        })
        .returning();
      if (!created) throw new Error("purchase_orders insert returned no row");
      order = created;
    } else {
      order = { ...existing.order, rowVersion: await bumpOrder(tx, ctx, existing.order) };
    }

    const [revision] = await tx
      .insert(purchaseOrderRevisions)
      .values({
        id: payload.revisionId,
        workspaceId: ctx.workspaceId,
        orderId: order.id,
        revisionNo: (existing?.latest.revisionNo ?? 0) + 1,
        partyId: supplier.id,
        supplierName: supplier.displayName,
        state: "SUBMITTED",
        totalMinor: purchaseOrderTotal(payload.lines),
        submittedByPrincipalId: ctx.principalId,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!revision) throw new Error("purchase_order_revisions insert returned no row");
    await tx.insert(purchaseOrderLines).values(
      payload.lines.map((line, index) => ({
        workspaceId: ctx.workspaceId,
        revisionId: revision.id,
        lineKey: line.lineKey,
        lineNo: index + 1,
        itemId: line.itemId,
        quantity: line.quantity,
        unitPriceMinor: BigInt(line.unitPriceMinor),
        createdByCommandId: envelope.commandId,
      })),
    );

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: existing === undefined ? "purchase_order.submitted" : "purchase_order.resubmitted",
      entityType: "purchase_order",
      entityId: order.id,
      ...(existing === undefined ? {} : { beforeState: { ...orderState(existing.order), revision: revisionState(existing.latest) } }),
      afterState: { ...orderState(order), revision: revisionState(revision), lines: payload.lines },
      changedFields: ["revision", "lines", "rowVersion"],
    });

    return { recordId: order.id, rowVersion: order.rowVersion, recordStatus: "SUBMITTED", warnings: [...warnings] };
  },
};

/** The waiting revision a person decides, at the version of the order they saw. */
async function loadWaiting(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  payload: { orderId: string; revisionId: string },
  to: "APPROVED" | "REJECTED",
): Promise<LockedOrder> {
  const found = await lockPurchaseOrder(tx, ctx, payload.orderId);
  if (found === undefined) throw orderNotFound(payload.orderId);
  checkOptimisticVersion(envelope, found.order.rowVersion);
  if (found.order.cancelledAt !== null) {
    throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: "CANCELLED", to });
  }
  if (found.latest.id !== payload.revisionId) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", {
      referenceType: "purchase_order_revision",
      referenceId: payload.revisionId,
    });
  }
  if (found.latest.state !== "SUBMITTED") {
    throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: found.latest.state, to });
  }
  return found;
}

type Decision =
  | { state: "APPROVED"; decisionKind: PurchaseDecisionKind; decisionNote: string | null; eventType: HistoryEventType }
  | { state: "REJECTED"; rejectedReason: string; eventType: HistoryEventType };

async function decide(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  found: LockedOrder,
  { eventType, ...decision }: Decision,
): Promise<CommandExecuteResult> {
  const [decided] = await tx
    .update(purchaseOrderRevisions)
    .set({
      ...decision,
      decidedByPrincipalId: ctx.principalId,
      decidedAt: new Date(),
      rowVersion: sql`${purchaseOrderRevisions.rowVersion} + 1`,
    })
    .where(
      and(eq(purchaseOrderRevisions.workspaceId, ctx.workspaceId), eq(purchaseOrderRevisions.id, found.latest.id)),
    )
    .returning();
  if (!decided) throw new Error("purchase_order_revisions update returned no row");
  const rowVersion = await bumpOrder(tx, ctx, found.order);

  await appendAuditEvent(tx, ctx, envelope, {
    eventType,
    entityType: "purchase_order",
    entityId: found.order.id,
    beforeState: { ...orderState(found.order), revision: revisionState(found.latest) },
    afterState: { ...orderState({ ...found.order, rowVersion }), revision: revisionState(decided) },
    changedFields: ["revision", "rowVersion"],
  });
  return { recordId: found.order.id, rowVersion, recordStatus: decision.state, warnings: [] };
}

/** `approve-purchase-order.v1`: a second person agrees; the dispatcher refuses whoever submitted it. */
const approvePurchaseOrderCommand: CommandDefinition<ApprovePurchaseOrderPayload> = {
  name: "approve-purchase-order",
  version: 1,
  module: "PURCHASING",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: approvePurchaseOrderPayload,
  branchAuthorization: orderBranch,
  maker: submitter,

  async execute(tx, ctx, envelope, payload) {
    const found = await loadWaiting(tx, ctx, envelope, payload, "APPROVED");
    return decide(tx, ctx, envelope, found, {
      state: "APPROVED",
      decisionKind: "REVIEWED",
      decisionNote: payload.note ?? null,
      eventType: "purchase_order.approved",
    });
  },
};

/** `reject-purchase-order.v1`: refused with a reason; a corrected version can follow. */
const rejectPurchaseOrderCommand: CommandDefinition<RejectPurchaseOrderPayload> = {
  name: "reject-purchase-order",
  version: 1,
  module: "PURCHASING",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: rejectPurchaseOrderPayload,
  branchAuthorization: orderBranch,
  maker: submitter,

  async execute(tx, ctx, envelope, payload) {
    const found = await loadWaiting(tx, ctx, envelope, payload, "REJECTED");
    return decide(tx, ctx, envelope, found, {
      state: "REJECTED",
      rejectedReason: payload.reason,
      eventType: "purchase_order.rejected",
    });
  },
};

/**
 * `self-approve-purchase-order.v1` (ADR-0017): the one decision its own maker
 * takes, so it is a command of its own and not a hole in the maker check. Only
 * a Director, only on the version they submitted, and the order keeps
 * `SELF_APPROVED` for whoever reads its history.
 */
const selfApprovePurchaseOrderCommand: CommandDefinition<SelfApprovePurchaseOrderPayload> = {
  name: "self-approve-purchase-order",
  version: 1,
  module: "PURCHASING",
  allowedRoles: ["DIRECTOR"],
  requiresHumanPrincipal: true,
  payloadSchema: selfApprovePurchaseOrderPayload,
  branchAuthorization: orderBranch,

  async execute(tx, ctx, envelope, payload) {
    const found = await loadWaiting(tx, ctx, envelope, payload, "APPROVED");
    if (found.latest.submittedByPrincipalId !== ctx.principalId) {
      throw new CommandError(403, "PURCHASE_ORDER_NOT_SUBMITTER");
    }
    return decide(tx, ctx, envelope, found, {
      state: "APPROVED",
      decisionKind: "SELF_APPROVED",
      decisionNote: null,
      eventType: "purchase_order.self_approved",
    });
  },
};

/**
 * `cancel-purchase-order.v1`: nothing more is expected. Whoever asked for the
 * order, an Administrateur or Direction. A version still waiting is withdrawn
 * with it, so nobody is asked to decide a cancelled order.
 */
const cancelPurchaseOrderCommand: CommandDefinition<CancelPurchaseOrderPayload> = {
  name: "cancel-purchase-order",
  version: 1,
  module: "PURCHASING",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: cancelPurchaseOrderPayload,
  branchAuthorization: orderBranch,

  async execute(tx, ctx, envelope, payload) {
    const found = await lockPurchaseOrder(tx, ctx, payload.orderId);
    if (found === undefined) throw orderNotFound(payload.orderId);
    checkOptimisticVersion(envelope, found.order.rowVersion);
    if (found.order.cancelledAt !== null) {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: "CANCELLED", to: "CANCELLED" });
    }
    if (ctx.role === "TECHNICIAN" && found.order.requesterPrincipalId !== ctx.principalId) {
      throw new CommandError(403, "PURCHASE_ORDER_NOT_REQUESTER");
    }
    // The company owes for goods the store took, so the order stands.
    if ((await acceptedByLine(tx, ctx, found.order.id)).size > 0) {
      throw new CommandError(409, "PURCHASE_ORDER_ALREADY_RECEIVED");
    }

    let revision = found.latest;
    if (revision.state === "SUBMITTED") {
      const [withdrawn] = await tx
        .update(purchaseOrderRevisions)
        .set({ state: "WITHDRAWN", rowVersion: sql`${purchaseOrderRevisions.rowVersion} + 1` })
        .where(and(eq(purchaseOrderRevisions.workspaceId, ctx.workspaceId), eq(purchaseOrderRevisions.id, revision.id)))
        .returning();
      if (!withdrawn) throw new Error("purchase_order_revisions update returned no row");
      revision = withdrawn;
    }
    const [cancelled] = await tx
      .update(purchaseOrders)
      .set({
        cancelledAt: new Date(),
        cancelledByPrincipalId: ctx.principalId,
        cancelReason: payload.reason,
        rowVersion: found.order.rowVersion + 1,
      })
      .where(and(eq(purchaseOrders.workspaceId, ctx.workspaceId), eq(purchaseOrders.id, found.order.id)))
      .returning();
    if (!cancelled) throw new Error("purchase_orders update returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "purchase_order.cancelled",
      entityType: "purchase_order",
      entityId: cancelled.id,
      beforeState: { ...orderState(found.order), revision: revisionState(found.latest) },
      afterState: { ...orderState(cancelled), revision: revisionState(revision) },
      changedFields: ["cancelledAt", "cancelledByPrincipalId", "cancelReason", "revision", "rowVersion"],
    });
    return { recordId: cancelled.id, rowVersion: cancelled.rowVersion, recordStatus: "CANCELLED", warnings: [] };
  },
};

registerCommand(submitPurchaseOrderCommand);
registerCommand(approvePurchaseOrderCommand);
registerCommand(rejectPurchaseOrderCommand);
registerCommand(selfApprovePurchaseOrderCommand);
registerCommand(cancelPurchaseOrderCommand);
