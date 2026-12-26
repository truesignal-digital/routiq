import type { CommandEnvelope } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { operationalIssues, workOrders } from "../db/schema.js";
import { appendAuditEvent, type CommandContext, type Tx } from "./dispatcher.js";
import { nextIssueNumber } from "./numbering.js";
import {
  groundAssetForIssue,
  loadIssueForUpdate,
  openAvailabilityInterval,
  type IssueRow,
  type WorkOrderRow,
} from "./work-order-lookup.js";

export interface SendBack {
  reason: string;
  /** The answer to "can it be driven?"; undefined when nobody was asked. */
  safetyCritical?: boolean | undefined;
  /** The problem to create when none was behind the repair; undefined creates none. */
  newIssueId?: string | undefined;
}

type SentBackFacts = Pick<
  IssueRow,
  "sentBackAt" | "sentBackReason" | "sentBackWorkOrderId" | "sentBackByCommandId"
>;

/**
 * A finished repair that repaired nothing: Direction refusing its end and the
 * driver finding the same fault are one act (#764, #885), so the inbox and
 * History show them alike and only the name differs.
 *
 * What the repair cost is not touched. A completion still waiting for a yes
 * goes back to APPROVED; one that took effect stays COMPLETED, because an order
 * never reopens, and the problem behind it is what comes back. The caller
 * holds the order's lock.
 */
export async function sendRepairBack(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  workOrder: WorkOrderRow,
  sendBack: SendBack,
): Promise<{ rowVersion: number; status: WorkOrderRow["status"] }> {
  const at = new Date();
  const facts: SentBackFacts = {
    sentBackAt: at,
    sentBackReason: sendBack.reason,
    sentBackWorkOrderId: workOrder.id,
    sentBackByCommandId: envelope.commandId,
  };

  let issueId = workOrder.issueId;
  if (issueId !== null) {
    await reopenIssue(tx, ctx, envelope, await loadIssueForUpdate(tx, ctx, issueId), facts, sendBack);
  } else if (sendBack.newIssueId !== undefined) {
    issueId = sendBack.newIssueId;
    await reportFromRepair(tx, ctx, envelope, workOrder, issueId, facts, sendBack);
  }

  return returnOrder(tx, ctx, envelope, workOrder, issueId, sendBack.reason);
}

const issueState = (issue: IssueRow) => ({
  status: issue.status,
  safetyCritical: issue.safetyCritical,
  resolvedAt: issue.resolvedAt?.toISOString() ?? null,
  resolutionNote: issue.resolutionNote,
  dismissedAt: issue.dismissedAt?.toISOString() ?? null,
  dismissReason: issue.dismissReason,
  takenByPrincipalId: issue.takenByPrincipalId,
  takenAt: issue.takenAt?.toISOString() ?? null,
  sentBackAt: issue.sentBackAt?.toISOString() ?? null,
  sentBackReason: issue.sentBackReason,
  sentBackWorkOrderId: issue.sentBackWorkOrderId,
  rowVersion: issue.rowVersion,
});

async function reopenIssue(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  issue: IssueRow,
  facts: SentBackFacts,
  { safetyCritical }: SendBack,
): Promise<void> {
  const offRoad = (await openAvailabilityInterval(tx, ctx, issue.assetId, { forUpdate: true })) !== undefined;
  const next = {
    status: "OPEN" as const,
    // Off the road, an answer can only add the mark: taking it off a stopped
    // vehicle's problem is change-issue-severity's, for its own roles.
    safetyCritical: offRoad
      ? issue.safetyCritical || safetyCritical === true
      : (safetyCritical ?? issue.safetyCritical),
    resolvedAt: null,
    resolutionNote: null,
    dismissedAt: null,
    dismissReason: null,
    // Nobody has it again until somebody says so: it goes back to the top.
    takenByPrincipalId: null,
    takenAt: null,
    ...facts,
    rowVersion: issue.rowVersion + 1,
  };
  await tx
    .update(operationalIssues)
    .set(next)
    .where(and(eq(operationalIssues.workspaceId, ctx.workspaceId), eq(operationalIssues.id, issue.id)));

  const beforeState = issueState(issue);
  const afterState = issueState({ ...issue, ...next });
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "operational_issue.sent_back",
    entityType: "operational_issue",
    entityId: issue.id,
    beforeState,
    afterState,
    changedFields: changed(beforeState, afterState),
  });

  if (safetyCritical === true) {
    await groundAssetForIssue(tx, ctx, envelope, {
      assetId: issue.assetId,
      issueId: issue.id,
      openedAt: facts.sentBackAt!,
    });
  }
}

/** A repair nobody reported a problem for leaves one behind when it is sent back. */
async function reportFromRepair(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  workOrder: WorkOrderRow,
  issueId: string,
  facts: SentBackFacts,
  { reason, safetyCritical = false }: SendBack,
): Promise<void> {
  const reportedAt = facts.sentBackAt!;
  const report = {
    id: issueId,
    number: await nextIssueNumber(tx, ctx),
    assetId: workOrder.assetId,
    description: reason,
    safetyCritical,
  };
  await tx.insert(operationalIssues).values({
    ...report,
    ...facts,
    workspaceId: ctx.workspaceId,
    reportedAt,
    createdByCommandId: envelope.commandId,
  });
  const afterState = {
    ...report,
    category: null,
    reportedAt: reportedAt.toISOString(),
    sentBackWorkOrderId: workOrder.id,
    status: "OPEN",
    rowVersion: 1,
  };
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "operational_issue.reported",
    entityType: "operational_issue",
    entityId: issueId,
    afterState,
    changedFields: Object.keys(afterState),
  });
  if (safetyCritical) {
    await groundAssetForIssue(tx, ctx, envelope, {
      assetId: workOrder.assetId,
      issueId,
      openedAt: reportedAt,
    });
  }
}

/**
 * The order's side. The held completion facts are cleared from an order that
 * goes back to APPROVED, so it never shows a completion nobody accepted; the
 * trail keeps them.
 */
async function returnOrder(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  workOrder: WorkOrderRow,
  issueId: string | null,
  reason: string,
): Promise<{ rowVersion: number; status: WorkOrderRow["status"] }> {
  const undone =
    workOrder.status === "COMPLETION_SUBMITTED"
      ? {
          status: "APPROVED" as const,
          declaredCostMinor: null,
          costOutcome: null,
          summary: null,
          resolveLinkedIssue: false,
          completedAt: null,
        }
      : {};
  const next = {
    ...undone,
    issueId,
    completionRejectReason: reason,
    rowVersion: workOrder.rowVersion + 1,
  };
  await tx
    .update(workOrders)
    .set(next)
    .where(and(eq(workOrders.workspaceId, ctx.workspaceId), eq(workOrders.id, workOrder.id)));

  const state = (order: WorkOrderRow) => ({
    status: order.status,
    issueId: order.issueId,
    declaredCostMinor: order.declaredCostMinor?.toString() ?? null,
    costOutcome: order.costOutcome,
    summary: order.summary,
    resolveLinkedIssue: order.resolveLinkedIssue,
    completedAt: order.completedAt?.toISOString() ?? null,
    completionRejectReason: order.completionRejectReason,
    rowVersion: order.rowVersion,
  });
  const after = { ...workOrder, ...next };
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "work_order.completion_rejected",
    entityType: "work_order",
    entityId: workOrder.id,
    beforeState: state(workOrder),
    afterState: state(after),
    changedFields: changed(state(workOrder), state(after)),
  });
  return { rowVersion: after.rowVersion, status: after.status };
}

function changed(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return Object.keys(after).filter((key) => before[key] !== after[key]);
}
