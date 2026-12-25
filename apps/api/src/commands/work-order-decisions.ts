import {
  approveWorkOrderClosurePayload,
  approveWorkOrderPayload,
  rejectWorkOrderCompletionPayload,
  rejectWorkOrderCompletionV1Payload,
  rejectWorkOrderPayload,
  type CommandEnvelope,
} from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { workOrders } from "../db/schema.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";
import {
  lastActorForEvents,
  loadWorkOrderForUpdate,
  workOrderBranchIds,
  WORK_ORDER_COMPLETION_EVENTS,
  type WorkOrderRow,
} from "./work-order-lookup.js";
import { resolveLinkedIssueOnCompletion } from "./issue-decisions.js";
import { receiptActor } from "./makers.js";
import { sendRepairBack, type SendBack } from "./send-back-repair.js";

type ApproveWorkOrderPayload = z.infer<typeof approveWorkOrderPayload>;
type ApproveWorkOrderClosurePayload = z.infer<
  typeof approveWorkOrderClosurePayload
>;
type RejectWorkOrderPayload = z.infer<typeof rejectWorkOrderPayload>;
type RejectWorkOrderCompletionPayload = z.infer<
  typeof rejectWorkOrderCompletionPayload
>;
type RejectWorkOrderCompletionV1Payload = z.infer<
  typeof rejectWorkOrderCompletionV1Payload
>;

/**
 * A pending work order, locked, in the state this decision resolves. Who may
 * not decide it is the dispatcher's maker check, through the two hooks below.
 */
async function loadPendingDecision(
  tx: Tx,
  ctx: CommandContext,
  envelope: Parameters<typeof checkOptimisticVersion>[0],
  workOrderId: string,
  pending: "SUBMITTED" | "COMPLETION_SUBMITTED",
  to: WorkOrderRow["status"],
): Promise<WorkOrderRow> {
  const workOrder = await loadWorkOrderForUpdate(tx, ctx, workOrderId);
  checkOptimisticVersion(envelope, workOrder.rowVersion);

  if (workOrder.status !== pending) {
    throw new CommandError(409, "INVALID_STATE_TRANSITION", {
      from: workOrder.status,
      to,
    });
  }
  return workOrder;
}

/** The work order, locked for the transaction; undefined when it does not exist. */
async function lockWorkOrder(
  tx: Tx,
  ctx: CommandContext,
  workOrderId: string,
): Promise<WorkOrderRow | undefined> {
  const [workOrder] = await tx
    .select()
    .from(workOrders)
    .where(and(eq(workOrders.workspaceId, ctx.workspaceId), eq(workOrders.id, workOrderId)))
    .for("update");
  return workOrder;
}

/** Creation's maker is whoever asked for the spend. */
async function workOrderRequester(
  tx: Tx,
  ctx: CommandContext,
  payload: { workOrderId: string },
): Promise<string | undefined> {
  const workOrder = await lockWorkOrder(tx, ctx, payload.workOrderId);
  return workOrder ? receiptActor(tx, ctx, workOrder.createdByCommandId) : undefined;
}

/**
 * A completion's maker is whoever declared it, found on the audit trail, which
 * stamps its actor in the same transaction as the write — so a completion
 * cannot exist without an author to compare.
 */
async function workOrderCompleter(
  tx: Tx,
  ctx: CommandContext,
  payload: { workOrderId: string },
): Promise<string | undefined> {
  const workOrder = await lockWorkOrder(tx, ctx, payload.workOrderId);
  return workOrder
    ? lastActorForEvents(tx, ctx, workOrder.id, WORK_ORDER_COMPLETION_EVENTS)
    : undefined;
}

async function writeStatus(
  tx: Tx,
  ctx: CommandContext,
  workOrder: WorkOrderRow,
  set: Partial<typeof workOrders.$inferInsert>,
): Promise<number> {
  const rowVersion = workOrder.rowVersion + 1;
  await tx
    .update(workOrders)
    .set({ ...set, rowVersion })
    .where(
      and(
        eq(workOrders.workspaceId, ctx.workspaceId),
        eq(workOrders.id, workOrder.id),
      ),
    );
  return rowVersion;
}

/**
 * Authorizes the expected spend on an order a threshold rule held back.
 * SUBMITTED → APPROVED, and nobody approves their own request — the same rule
 * approve-entry holds, for the same reason: a threshold that the person who
 * tripped it can clear themselves is not a threshold.
 */
export const approveWorkOrder: CommandDefinition<ApproveWorkOrderPayload> = {
  name: "approve-work-order",
  version: 1,
  module: "MAINTENANCE",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: approveWorkOrderPayload,
  branchAuthorization: { kind: "branches", resolve: workOrderBranchIds },
  maker: workOrderRequester,

  async execute(tx, ctx, envelope, payload) {
    const workOrder = await loadPendingDecision(
      tx, ctx, envelope, payload.workOrderId, "SUBMITTED", "APPROVED",
    );
    const rowVersion = await writeStatus(tx, ctx, workOrder, { status: "APPROVED" });

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "work_order.approved",
      entityType: "work_order",
      entityId: workOrder.id,
      beforeState: { status: "SUBMITTED", rowVersion: workOrder.rowVersion },
      afterState: {
        status: "APPROVED",
        rowVersion,
        approvalNote: payload.note ?? null,
      },
      changedFields: ["status", "rowVersion"],
    });

    return { recordId: workOrder.id, rowVersion, recordStatus: "APPROVED", warnings: [] };
  },
};

/**
 * Refuses the spend: SUBMITTED → REJECTED, terminal. Same maker/checker split
 * as its approving pair — refusing your own request is as much a decision on it
 * as granting it.
 */
export const rejectWorkOrder: CommandDefinition<RejectWorkOrderPayload> = {
  name: "reject-work-order",
  version: 1,
  module: "MAINTENANCE",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: rejectWorkOrderPayload,
  branchAuthorization: { kind: "branches", resolve: workOrderBranchIds },
  maker: workOrderRequester,

  async execute(tx, ctx, envelope, payload) {
    const workOrder = await loadPendingDecision(
      tx, ctx, envelope, payload.workOrderId, "SUBMITTED", "REJECTED",
    );
    const rejectedAt = new Date();
    const rowVersion = await writeStatus(tx, ctx, workOrder, {
      status: "REJECTED",
      rejectReason: payload.reason,
      rejectedAt,
    });

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "work_order.rejected",
      entityType: "work_order",
      entityId: workOrder.id,
      beforeState: {
        status: "SUBMITTED",
        rejectReason: null,
        rejectedAt: null,
        rowVersion: workOrder.rowVersion,
      },
      afterState: {
        status: "REJECTED",
        rejectReason: payload.reason,
        rejectedAt: rejectedAt.toISOString(),
        rowVersion,
      },
      changedFields: ["status", "rejectReason", "rejectedAt", "rowVersion"],
    });

    return { recordId: workOrder.id, rowVersion, recordStatus: "REJECTED", warnings: [] };
  },
};

/**
 * Accepts the completion the workshop declared: COMPLETION_SUBMITTED →
 * COMPLETED, and — when the completion asked for it — resolves the linked
 * signalement in the same transaction. The person refused here is the one who
 * DECLARED the completion, not the one who opened the order: what is being
 * checked is the money that was spent, and whoever wrote that number down is
 * the maker of this decision.
 */
export const approveWorkOrderClosure: CommandDefinition<ApproveWorkOrderClosurePayload> =
  {
    name: "approve-work-order-closure",
    version: 1,
    module: "MAINTENANCE",
    allowedRoles: ["DIRECTOR", "ADMIN"],
    payloadSchema: approveWorkOrderClosurePayload,
    branchAuthorization: { kind: "branches", resolve: workOrderBranchIds },
    maker: workOrderCompleter,

    async execute(tx, ctx, envelope, payload) {
      const workOrder = await loadPendingDecision(
        tx, ctx, envelope, payload.workOrderId, "COMPLETION_SUBMITTED", "COMPLETED",
      );
      const rowVersion = await writeStatus(tx, ctx, workOrder, { status: "COMPLETED" });

      await appendAuditEvent(tx, ctx, envelope, {
        eventType: "work_order.completion_approved",
        entityType: "work_order",
        entityId: workOrder.id,
        beforeState: {
          status: "COMPLETION_SUBMITTED",
          rowVersion: workOrder.rowVersion,
        },
        afterState: {
          status: "COMPLETED",
          rowVersion,
          approvalNote: payload.note ?? null,
        },
        changedFields: ["status", "rowVersion"],
      });

      if (workOrder.resolveLinkedIssue) {
        await resolveLinkedIssueOnCompletion(tx, ctx, envelope, workOrder, workOrder.summary);
      }

      return { recordId: workOrder.id, rowVersion, recordStatus: "COMPLETED", warnings: [] };
    },
  };

/**
 * Sends a declared completion back: COMPLETION_SUBMITTED → APPROVED. The work
 * stays open — costs can be corrected by reversal and new postings, and the
 * workshop resubmits. The problem behind it goes back to To do, and when there
 * was none a new one says what is still wrong (#764).
 */
export const rejectWorkOrderCompletion: CommandDefinition<RejectWorkOrderCompletionPayload> = {
  name: "reject-work-order-completion",
  version: 2,
  module: "MAINTENANCE",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: rejectWorkOrderCompletionPayload,
  branchAuthorization: { kind: "branches", resolve: workOrderBranchIds },
  maker: workOrderCompleter,

  async execute(tx, ctx, envelope, payload) {
    return refuseCompletion(tx, ctx, envelope, payload.workOrderId, payload);
  },
};

/** v1: a reason and nothing else, from a client that cannot name a new problem. */
export const rejectWorkOrderCompletionV1: CommandDefinition<RejectWorkOrderCompletionV1Payload> = {
  ...rejectWorkOrderCompletion,
  version: 1,
  payloadSchema: rejectWorkOrderCompletionV1Payload,

  async execute(tx, ctx, envelope, payload) {
    return refuseCompletion(tx, ctx, envelope, payload.workOrderId, { reason: payload.reason });
  },
};

async function refuseCompletion(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  workOrderId: string,
  sendBack: SendBack,
): ReturnType<CommandDefinition<RejectWorkOrderCompletionPayload>["execute"]> {
  const workOrder = await loadPendingDecision(
    tx, ctx, envelope, workOrderId, "COMPLETION_SUBMITTED", "APPROVED",
  );
  const { rowVersion, status } = await sendRepairBack(tx, ctx, envelope, workOrder, sendBack);
  return { recordId: workOrder.id, rowVersion, recordStatus: status, warnings: [] };
}

registerCommand(approveWorkOrder);
registerCommand(rejectWorkOrder);
registerCommand(approveWorkOrderClosure);
registerCommand(rejectWorkOrderCompletion);
registerCommand(rejectWorkOrderCompletionV1);
