import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { resolveAuthContext } from "../auth/context.js";
import { dispatchCommand } from "../commands/dispatcher.js";
import { commands, importRows, imports } from "../db/schema.js";
import { inWorkspace } from "../db/tenant.js";
import { JobTryFailed, type JobDefinition, type JobRun, type StepResult } from "../jobs/job.js";
import { reportUnexpectedFailure } from "../observability/sentry.js";
import { enabledModuleSet } from "../reads/read-gate.js";
import { importKind } from "./kind.js";
import { mayConfirm } from "./load.js";
import { rowCommandKey, rowDone, rowGivenUp, RUN_IMPORT } from "./run-state.js";

/**
 * Saves a confirmed import, one row per step (ADR-0021). What is left to do is
 * worked out from the receipts each time, so the job can stop at any moment and
 * carry on, and a row that runs twice is saved once.
 */
export const runImport: JobDefinition = {
  kind: RUN_IMPORT,
  async step({ db, workspaceId, subjectId: importId, signal }): Promise<StepResult> {
    const next = await inWorkspace(db, workspaceId, async (tx) => {
      const [record] = await tx
        .select({ kind: imports.kind, confirmedBy: imports.confirmedByPrincipalId })
        .from(imports)
        .where(and(eq(imports.workspaceId, workspaceId), eq(imports.id, importId)));
      const kind = record === undefined ? undefined : importKind(record.kind);
      if (record?.confirmedBy == null || kind === undefined) return { stopped: "IMPORT_NOT_FOUND" };

      // Asked again for every row: whoever confirmed may have lost their access since.
      const auth = await resolveAuthContext(tx, { principalId: record.confirmedBy, workspaceId });
      if (auth === null) return { stopped: "IMPORT_CONFIRMER_ACCESS_LOST" };
      const refusal = mayConfirm(auth, kind, await enabledModuleSet(tx, workspaceId));
      if (refusal !== undefined) return { stopped: refusal === "MODULE_DISABLED" ? "IMPORT_MODULE_OFF" : "IMPORT_CONFIRMER_ACCESS_LOST" };

      const [row] = await tx
        .select({ id: importRows.id, plan: importRows.plan })
        .from(importRows)
        .innerJoin(imports, and(eq(imports.workspaceId, importRows.workspaceId), eq(imports.id, importRows.importId)))
        .where(
          and(
            eq(importRows.workspaceId, workspaceId),
            eq(importRows.importId, importId),
            sql`${importRows.plan} is not null and not ${rowDone} and not ${rowGivenUp}`,
          ),
        )
        .orderBy(asc(importRows.sheetPosition), asc(importRows.line))
        .limit(1);
      return { auth, row };
    });
    if ("stopped" in next) return { state: "stopped", code: next.stopped };
    const { auth, row } = next;
    if (row?.plan == null) {
      await compareWithRecords(db, workspaceId, importId);
      return { state: "finished" };
    }

    for (const [place, command] of row.plan.entries()) {
      if (signal.aborted) return { state: "progress" };
      const receipts = await inWorkspace(db, workspaceId, (tx) =>
        tx
          .select({ key: commands.idempotencyKey, type: commands.commandType, result: commands.result })
          .from(commands)
          .where(and(eq(commands.workspaceId, workspaceId), eq(commands.importRowId, row.id), eq(commands.status, "EXECUTED"))),
      );
      const idempotencyKey = rowCommandKey(row.id, place, command.name);
      if (receipts.some((receipt) => receipt.key === idempotencyKey)) continue;
      const earlier = command.after === undefined ? undefined : receipts.find((receipt) => receipt.type === command.after);
      const expectedVersion = (earlier?.result as { rowVersion?: number } | null | undefined)?.rowVersion;
      const commandId = randomUUID();
      const { status } = await dispatchCommand(
        db,
        auth,
        {
          name: command.name,
          version: command.version,
          envelope: { commandId, idempotencyKey, origin: "CSV_IMPORT", ...(expectedVersion === undefined ? {} : { expectedVersion }) },
          payload: command.payload,
        },
        undefined,
        { importRowId: row.id },
      );
      if (status === 200) continue;
      if (status >= 500) throw new JobTryFailed("IMPORT_ROW_FAILED");
      // The refusal is what keeps this row from being picked again.
      const [refusal] = await inWorkspace(db, workspaceId, (tx) =>
        tx
          .select({ id: commands.id })
          .from(commands)
          .where(and(eq(commands.workspaceId, workspaceId), eq(commands.clientCommandId, commandId))),
      );
      if (refusal === undefined) throw new JobTryFailed("IMPORT_RECEIPT_MISSING");
      break;
    }
    return { state: "progress" };
  },
};

/** The records are the truth. A difference with the receipts is a bug to look into, not something to hide. */
async function compareWithRecords(db: JobRun["db"], workspaceId: string, importId: string): Promise<void> {
  const { found, saved } = await inWorkspace(db, workspaceId, async (tx) => {
    const [record] = await tx
      .select({ kind: imports.kind })
      .from(imports)
      .where(and(eq(imports.workspaceId, workspaceId), eq(imports.id, importId)));
    const [counted] = await tx
      .select({ saved: sql<number>`count(distinct ${commands.importRowId})::int` })
      .from(commands)
      .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
      .where(and(eq(commands.workspaceId, workspaceId), eq(importRows.importId, importId), eq(commands.status, "EXECUTED")));
    const records = await importKind(record?.kind ?? "")?.saved(tx, workspaceId, importId);
    return { found: records?.records, saved: counted?.saved ?? 0 };
  });
  if (found === saved) return;
  reportUnexpectedFailure(new Error("an import's records differ from its receipts"), {
    commandId: importId,
    workspaceId,
    commandType: RUN_IMPORT,
    origin: "CSV_IMPORT",
  });
}
