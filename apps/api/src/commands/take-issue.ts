import { takeIssuePayload, type CommandEnvelope } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { operationalIssues, principals } from "../db/schema.js";
import {
  appendAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";
import { issueBranchIds, loadIssueForUpdate, type IssueRow } from "./work-order-lookup.js";

type TakeIssuePayload = z.infer<typeof takeIssuePayload>;

const takerState = (issue: Pick<IssueRow, "takenByPrincipalId" | "takenAt" | "rowVersion">) => ({
  takenByPrincipalId: issue.takenByPrincipalId,
  takenAt: issue.takenAt?.toISOString() ?? null,
  rowVersion: issue.rowVersion,
});

/**
 * Puts one person on a problem, or nobody, and records who was on it before.
 * The caller holds the row's lock. Planning a repair uses it too, because it
 * takes the problem for whoever plans it.
 */
export async function setIssueTaker(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  issue: IssueRow,
  takerPrincipalId: string | null,
): Promise<number> {
  const next = {
    takenByPrincipalId: takerPrincipalId,
    takenAt: takerPrincipalId === null ? null : new Date(),
    rowVersion: issue.rowVersion + 1,
  };
  await tx
    .update(operationalIssues)
    .set(next)
    .where(and(eq(operationalIssues.workspaceId, ctx.workspaceId), eq(operationalIssues.id, issue.id)));
  await appendAuditEvent(tx, ctx, envelope, {
    eventType:
      takerPrincipalId === null
        ? "operational_issue.let_go"
        : issue.takenByPrincipalId === null
          ? "operational_issue.taken"
          : "operational_issue.taken_over",
    entityType: "operational_issue",
    entityId: issue.id,
    beforeState: takerState(issue),
    afterState: takerState(next),
    changedFields: ["takenByPrincipalId", "takenAt", "rowVersion"],
  });
  return next.rowVersion;
}

/** "I'm on it", for the roles that repair (#885). It reserves nothing. */
export const takeIssue: CommandDefinition<TakeIssuePayload> = {
  name: "take-issue",
  version: 1,
  module: "MAINTENANCE",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: takeIssuePayload,
  branchAuthorization: { kind: "branches", resolve: issueBranchIds },

  async execute(tx, ctx, envelope, payload) {
    const issue = await loadIssueForUpdate(tx, ctx, payload.issueId);
    if (issue.status !== "OPEN") {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: issue.status, to: issue.status });
    }
    const mine = issue.takenByPrincipalId === ctx.principalId;

    if (payload.action === "LET_GO") {
      if (!mine) throw new CommandError(409, "ISSUE_NOT_YOURS");
    } else if (issue.takenByPrincipalId !== null && (mine || payload.action === "TAKE")) {
      const [taker] = await tx
        .select({ displayName: principals.displayName })
        .from(principals)
        .where(eq(principals.id, issue.takenByPrincipalId));
      throw new CommandError(409, "ISSUE_ALREADY_TAKEN", {
        takenBy: taker?.displayName ?? null,
        takenByYou: mine,
      });
    } else if (payload.action === "TAKE_OVER") {
      checkOptimisticVersion(envelope, issue.rowVersion);
    }

    const rowVersion = await setIssueTaker(
      tx,
      ctx,
      envelope,
      issue,
      payload.action === "LET_GO" ? null : ctx.principalId,
    );
    return { recordId: issue.id, rowVersion, warnings: [] };
  },
};

registerCommand(takeIssue);
