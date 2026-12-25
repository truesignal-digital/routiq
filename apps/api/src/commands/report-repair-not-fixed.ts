import { reportRepairNotFixedPayload } from "@routiq/contracts";
import type { z } from "zod";
import { CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";
import { assertDrivesVehicle } from "./own-records.js";
import { sendRepairBack } from "./send-back-repair.js";
import {
  completionStands,
  loadIssueForUpdate,
  loadWorkOrderForUpdate,
  workOrderBranchIds,
} from "./work-order-lookup.js";

type ReportRepairNotFixedPayload = z.infer<typeof reportRepairNotFixedPayload>;

/**
 * "It isn't fixed", from the person who drives the vehicle (#885). Most small
 * repairs finish with nobody's yes, so refusing a completion cannot cover them.
 *
 * The driver never confirms a repair, only says it failed; that is why it may
 * also be said while the repair waits for a yes, which stays with those who
 * give it. They refuse it there with reject-work-order-completion.
 *
 * No version is asked for: the checks below refuse whatever changed the repair
 * enough to matter, and the driver's phone may hold an old copy of it.
 */
export const reportRepairNotFixed: CommandDefinition<ReportRepairNotFixedPayload> = {
  name: "report-repair-not-fixed",
  version: 1,
  module: "MAINTENANCE",
  allowedRoles: ["DIRECTOR", "ADMIN", "DRIVER"],
  payloadSchema: reportRepairNotFixedPayload,
  branchAuthorization: { kind: "branches", resolve: workOrderBranchIds },

  async execute(tx, ctx, envelope, payload) {
    const workOrder = await loadWorkOrderForUpdate(tx, ctx, payload.workOrderId);
    await assertDrivesVehicle(tx, ctx, ["DRIVER"], workOrder.assetId);

    const issue =
      workOrder.issueId === null ? null : await loadIssueForUpdate(tx, ctx, workOrder.issueId);
    const alreadySentBack =
      workOrder.status === "APPROVED"
        ? workOrder.completionRejectReason !== null
        : workOrder.status === "COMPLETED" && issue?.status === "OPEN" && !completionStands(workOrder, issue);
    if (alreadySentBack) throw new CommandError(409, "REPAIR_ALREADY_SENT_BACK");
    if (
      workOrder.status !== "COMPLETED" &&
      !(workOrder.status === "COMPLETION_SUBMITTED" && ctx.role === "DRIVER")
    ) {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { from: workOrder.status, to: "APPROVED" });
    }

    const { rowVersion, status } = await sendRepairBack(tx, ctx, envelope, workOrder, payload);
    return { recordId: workOrder.id, rowVersion, recordStatus: status, warnings: [] };
  },
};

registerCommand(reportRepairNotFixed);
