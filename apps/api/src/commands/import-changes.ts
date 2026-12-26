import type { CommandEnvelope } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { checkOptimisticVersion, CommandError, type CommandContext, type Tx } from "./dispatcher.js";
import { importRows, imports } from "../db/schema.js";
import { loadImport, type LoadedImport } from "../imports/load.js";

/** What every command on an existing import starts with: locked, visible to this member, and the version they read. */
export async function openImport(tx: Tx, ctx: CommandContext, envelope: CommandEnvelope, importId: string): Promise<LoadedImport> {
  const loaded = await loadImport(tx, ctx, importId, { lock: true });
  if (loaded === undefined) throw unknownReference("import", importId);
  checkOptimisticVersion(envelope, loaded.record.rowVersion);
  return loaded;
}

export function unknownReference(referenceType: string, id: string | number): CommandError {
  return new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType, id });
}

/** The rows being saved now were agreed to as they are. */
export function refuseWhileRunning({ run }: LoadedImport): void {
  if (run?.state === "RUNNING") throw new CommandError(409, "IMPORT_ALREADY_RUNNING");
}

/** Every change to an import moves its version, whichever of its tables holds it. */
export async function changeImport(
  tx: Tx,
  { record }: LoadedImport,
  changes: Partial<Pick<typeof imports.$inferInsert, "status" | "answers" | "confirmedByPrincipalId" | "confirmedCounts">> & { confirmedNow?: true } = {},
): Promise<number> {
  const { confirmedNow, ...values } = changes;
  const rowVersion = record.rowVersion + 1;
  await tx
    .update(imports)
    .set({ ...values, ...(confirmedNow === true ? { confirmedAt: sql`now()` } : {}), updatedAt: sql`now()`, rowVersion })
    .where(and(eq(imports.workspaceId, record.workspaceId), eq(imports.id, record.id)));
  return rowVersion;
}

/** The list names the rows left of an import without reading its file again, so each change to a confirmed one counts them. */
export async function countRowsLeft(tx: Tx, { record }: LoadedImport, after: LoadedImport | undefined): Promise<void> {
  if (record.confirmedCounts === null || after === undefined) return;
  const { ready, toFix } = after.evaluation.counts;
  await tx
    .update(imports)
    .set({ confirmedCounts: { ...record.confirmedCounts, left: ready + toFix } })
    .where(and(eq(imports.workspaceId, record.workspaceId), eq(imports.id, record.id)));
}

export async function saveDecisions(
  tx: Tx,
  { record }: LoadedImport,
  rows: readonly { id: string; corrections: Record<string, string | null>; decision: "IMPORT" | "SKIP" | null }[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx.execute(sql`
    update ${importRows} set corrections = changed.corrections, decision = changed.decision, row_version = ${importRows.rowVersion} + 1
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as changed(id uuid, corrections jsonb, decision text)
    where ${importRows.workspaceId} = ${record.workspaceId} and ${importRows.importId} = ${record.id} and ${importRows.id} = changed.id`);
}

/** Freezes what each row becomes. A null plan takes the row out of the run. */
export async function savePlans(
  tx: Tx,
  { record }: LoadedImport,
  rows: readonly { id: string; recordId: string | null; plan: unknown }[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx.execute(sql`
    update ${importRows} set plan = nullif(agreed.plan, 'null'::jsonb),
      record_id = coalesce(${importRows.recordId}, agreed."recordId"), row_version = ${importRows.rowVersion} + 1
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as agreed(id uuid, "recordId" uuid, plan jsonb)
    where ${importRows.workspaceId} = ${record.workspaceId} and ${importRows.importId} = ${record.id} and ${importRows.id} = agreed.id`);
}
