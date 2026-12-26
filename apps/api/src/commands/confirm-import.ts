import { COMPANY_SETTINGS_ROLES, confirmImportPayload, type ConfirmImportPayload } from "@routiq/contracts";
import { changeImport, openImport, refuseWhileRunning, savePlans } from "./import-changes.js";
import { mayConfirm, type LoadedImport } from "../imports/load.js";
import { runImport } from "../imports/run-import.js";
import { tidySum } from "../imports/totals.js";
import { addJob } from "../jobs/queue.js";
import { enabledModuleSet } from "../reads/read-gate.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandDefinition } from "./dispatcher.js";

/**
 * Freezes what each ready row becomes and hands the import to the server job.
 * Also used again after a first run, for the rows that were fixed since.
 */
const confirmImport: CommandDefinition<ConfirmImportPayload> = {
  name: "confirm-import",
  version: 1,
  module: "CORE",
  allowedRoles: COMPANY_SETTINGS_ROLES,
  // Old money and permanent codes: somebody has to have read the check screen.
  requiresHumanPrincipal: true,
  payloadSchema: confirmImportPayload,
  branchAuthorization: { kind: "workspace" },
  async execute(tx, ctx, envelope, payload) {
    const loaded = await openImport(tx, ctx, envelope, payload.importId);
    refuseWhileRunning(loaded);
    const { kind, evaluation, plans, waiting } = loaded;
    const refusal = mayConfirm(ctx, kind, await enabledModuleSet(tx, ctx.workspaceId));
    if (refusal === "MODULE_DISABLED") throw new CommandError(403, refusal, { module: kind.module });
    if (refusal !== undefined) throw new CommandError(403, refusal, { command: "confirm-import.v1" });

    const { ready, toFix, existing, leftOut, saved } = evaluation.counts;
    const now = { ready, waiting: waiting.size, toFix, existing, leftOut };
    if (Object.entries(now).some(([name, value]) => payload.seen[name as keyof typeof now] !== value)) {
      throw new CommandError(409, "IMPORT_CHANGED", now);
    }
    const open = openPoints(loaded);
    if (open.length > 0 || (ready === 0 && loaded.unfinished.size === 0)) {
      throw new CommandError(422, "IMPORT_NOT_READY", { open });
    }

    await savePlans(
      tx,
      loaded,
      evaluation.rows
        .filter((row) => row.state !== "SAVED")
        .map((row) => ({ id: row.id, recordId: plans.get(row.id)?.recordId ?? null, plan: plans.get(row.id)?.commands ?? null })),
    );
    const agreed = {
      records: saved + ready,
      totals: Object.fromEntries(evaluation.totals.map((total) => [total.field, tidySum(total.saved + total.ready)])),
    };
    const rowVersion = await changeImport(tx, loaded, {
      status: "CONFIRMED",
      confirmedByPrincipalId: ctx.principalId,
      confirmedCounts: { ...agreed, left: toFix },
      confirmedNow: true,
    });
    const job = await addJob(tx, runImport, {
      workspaceId: ctx.workspaceId,
      subjectId: payload.importId,
      commandId: envelope.commandId,
      exclusiveKey: runImport.kind,
    });
    if (job === undefined) throw new CommandError(409, "IMPORT_ALREADY_RUNNING");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "import.confirmed",
      entityType: "import",
      entityId: payload.importId,
      afterState: { kind: kind.code, ...now, agreed },
      changedFields: ["status"],
    });
    return { recordId: payload.importId, rowVersion, recordStatus: "CONFIRMED" };
  },
};

/** What the person has not settled yet: an unanswered question, or a column we only guessed. */
function openPoints({ evaluation, sheets }: LoadedImport): string[] {
  return [
    ...evaluation.questions.filter((question) => question.answer === undefined).map((question) => question.code),
    ...sheets
      .filter((sheet) => sheet.included)
      .flatMap((sheet) => sheet.columns.filter((column) => column.field !== null && !column.sure).map((column) => `column.${sheet.position}.${column.index}`)),
  ];
}

registerCommand(confirmImport);
