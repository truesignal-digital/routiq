import type { Role } from "@routiq/contracts";
import { activeMembers, coversBranch, type Member } from "../../reads/active-members.js";
import { loadApprovalRules, matchApproval } from "../approvals.js";
import { tenantCommand } from "../dispatcher.js";
import type { NoticeContext } from "./registry.js";

function members({ tx, ctx, once }: NoticeContext): Promise<Member[]> {
  return once("members", () => activeMembers(tx, ctx.workspaceId));
}

/**
 * Everyone who may decide this record: the roles the command and the company's
 * approval rules let through, where they cover the branch, never its maker.
 * The same answer the command and the To do list give.
 */
export async function decidersOf(
  notice: NoticeContext,
  decision: {
    /** The approve command. */
    command: string;
    branchId: string;
    makerId: string | undefined;
    /** What the command's own `approvalContext` says; most say nothing. */
    context?: { branchId: string; amountMinor: bigint };
    /** Roles that may decide this one, when the record narrows them further. */
    roles?: readonly Role[];
  },
): Promise<Member[]> {
  const { command, branchId, makerId, context = {}, roles } = decision;
  const { allowedRoles } = tenantCommand(command);
  const rules = await notice.once(`rules:${command}`, () =>
    loadApprovalRules(notice.tx, notice.ctx.workspaceId, command),
  );
  return (await members(notice)).filter(
    (member) =>
      member.principalId !== makerId &&
      allowedRoles.includes(member.role) &&
      (roles === undefined || roles.includes(member.role)) &&
      coversBranch(member, branchId) &&
      matchApproval(rules, member.role, context).outcome === "AUTO_APPROVED",
  );
}

/** The person whose work was refused, while they are still here and still cover the branch. */
export async function makerOf(
  notice: NoticeContext,
  principalId: string | undefined,
  branchId: string,
): Promise<Member[]> {
  return (await members(notice)).filter(
    (member) => member.principalId === principalId && coversBranch(member, branchId),
  );
}
