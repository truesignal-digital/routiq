import {
  COMPANY_SETTINGS_ROLES,
  thresholdBandsProblem,
  updateApprovalThresholdV2Payload,
  updateApprovalThresholdV3Payload,
  type CommandEnvelope,
  type UpdateApprovalThresholdV2Payload,
  type UpdateApprovalThresholdV3Payload,
} from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { approvalRules } from "../db/schema.js";
import { loadApprovalBands, RECORDING_BAND_TYPES, WORK_ORDER_BAND_TYPES } from "./approval-bands.js";
import { recordApprovalRuleChange } from "./approval-rule-changes.js";
import {
  appendAuditEvent,
  appendNoChangeAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type CommandExecuteResult,
  type Tx,
} from "./dispatcher.js";

const isOneOf = (types: readonly string[], commandType: string) => types.includes(commandType);

/**
 * The company's bands in one change (#354): the recording threshold on
 * record-expense and record-revenue, the Finance ceiling on approve-entry and
 * reject-entry, and, when it is sent, the work-order limit on
 * create-work-order. Only the workspace-wide bands move, as in v1; Direction's
 * unbounded rules stay, so Direction still posts, decides and orders at any
 * amount. A change that moves nothing writes no rule and no change, so no
 * member is told about it; it leaves only the command.no_change event every
 * committed command owes (#153).
 */
async function moveBands(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  payload: UpdateApprovalThresholdV3Payload,
): Promise<CommandExecuteResult> {
  const bands = await loadApprovalBands(tx, ctx.workspaceId);
  checkOptimisticVersion(envelope, bands.version);

  const problem = thresholdBandsProblem(payload);
  if (problem !== undefined) throw new CommandError(422, problem);

  const first = bands.rows.find((rule) => !isOneOf(WORK_ORDER_BAND_TYPES, rule.commandType));
  if (bands.recordingThresholdMinor === null || bands.financeCeilingMinor === null || !first) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND");
  }
  if (payload.workOrderThresholdMinor !== undefined && bands.workOrderThresholdMinor === null) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND");
  }

  const recording = BigInt(payload.recordingThresholdMinor);
  const ceiling = BigInt(payload.financeCeilingMinor);
  const workOrder =
    payload.workOrderThresholdMinor === undefined ? undefined : BigInt(payload.workOrderThresholdMinor);
  const target = (commandType: string): bigint | undefined => {
    if (isOneOf(RECORDING_BAND_TYPES, commandType)) return recording;
    return isOneOf(WORK_ORDER_BAND_TYPES, commandType) ? workOrder : ceiling;
  };
  const after = {
    recordingThresholdMinor: recording.toString(),
    financeCeilingMinor: ceiling.toString(),
    ...(workOrder === undefined ? {} : { workOrderThresholdMinor: workOrder.toString() }),
  };

  const moved = bands.rows.flatMap((rule) => {
    const amountMaxMinor = target(rule.commandType);
    return amountMaxMinor === undefined || amountMaxMinor === rule.amountMaxMinor ? [] : [{ rule, amountMaxMinor }];
  });
  if (moved.length === 0) {
    await appendNoChangeAuditEvent(tx, ctx, envelope, after);
    return { recordId: first.id, rowVersion: first.rowVersion };
  }

  for (const { rule, amountMaxMinor } of moved) {
    const [updated] = await tx
      .update(approvalRules)
      .set({ amountMaxMinor, rowVersion: rule.rowVersion + 1 })
      .where(eq(approvalRules.id, rule.id))
      .returning();
    if (!updated) throw new Error("approval_rules update returned no row");
  }

  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "approval-threshold.updated",
    entityType: "approval_rule",
    entityId: first.id,
    beforeState: {
      recordingThresholdMinor: bands.recordingThresholdMinor.toString(),
      financeCeilingMinor: bands.financeCeilingMinor.toString(),
      ...(workOrder === undefined
        ? {}
        : { workOrderThresholdMinor: bands.workOrderThresholdMinor?.toString() ?? null }),
    },
    afterState: after,
    changedFields: [
      ...(bands.recordingThresholdMinor !== recording ? ["recordingThresholdMinor"] : []),
      ...(bands.financeCeilingMinor !== ceiling ? ["financeCeilingMinor"] : []),
      ...(workOrder !== undefined && bands.workOrderThresholdMinor !== workOrder ? ["workOrderThresholdMinor"] : []),
    ],
  });
  await recordApprovalRuleChange(tx, ctx, envelope.commandId, [
    ...new Set(moved.map(({ rule }) => rule.commandType)),
  ]);

  const movedFirst = moved.some(({ rule }) => rule.id === first.id);
  return { recordId: first.id, rowVersion: first.rowVersion + (movedFirst ? 1 : 0) };
}

/** The compatibility half of v3: the money chain alone. */
const updateApprovalThresholdV2: CommandDefinition<UpdateApprovalThresholdV2Payload> = {
  name: "update-approval-threshold",
  version: 2,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: updateApprovalThresholdV2Payload,
  branchAuthorization: { kind: "workspace" },
  execute: moveBands,
};

const updateApprovalThresholdV3: CommandDefinition<UpdateApprovalThresholdV3Payload> = {
  name: "update-approval-threshold",
  version: 3,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  payloadSchema: updateApprovalThresholdV3Payload,
  branchAuthorization: { kind: "workspace" },
  execute: moveBands,
};

registerCommand(updateApprovalThresholdV2);
registerCommand(updateApprovalThresholdV3);
