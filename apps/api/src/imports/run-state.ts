import type { ImportSummary } from "@routiq/contracts";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { backgroundJobs, commands, importRows, imports } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";

export const RUN_IMPORT = "run-import";

/** A row whose command ends in a server fault this often is left for the person, so it cannot hold up the rest. */
const MAX_FAULTS = 3;

/**
 * The same on every attempt, so a row is saved once however often it is tried.
 * The place keeps two commands of one name apart.
 */
export function rowCommandKey(rowId: string, place: number, command: string): string {
  return `${rowId}:${place}:${command}`;
}

const receipts = (condition: SQL): SQL<number> => sql<number>`(
  select count(*)::int from ${commands}
  where ${commands.workspaceId} = ${importRows.workspaceId} and ${commands.importRowId} = ${importRows.id} and ${condition}
)`;

/** Every command the person agreed to has a receipt. */
export const rowDone = sql<boolean>`(${receipts(sql`${commands.status} = 'EXECUTED'`)} >= jsonb_array_length(${importRows.plan}))`;

/** Refused, or failed too often, since the last confirmation. Confirming again gives the row a new chance. */
export const rowGivenUp = sql<boolean>`(
  ${receipts(sql`${commands.status} = 'REJECTED' and ${commands.executedAt} >= ${imports.confirmedAt}`)} > 0
  or ${receipts(sql`${commands.status} = 'FAILED' and ${commands.executedAt} >= ${imports.confirmedAt}`)} >= ${MAX_FAULTS}
)`;

export type ImportRun = NonNullable<ImportSummary["run"]>;

/** How far each import got. An import that was never confirmed has no entry. */
export async function importRuns(tx: TenantTx, workspaceId: string, importIds: readonly string[]): Promise<Map<string, ImportRun>> {
  if (importIds.length === 0) return new Map();
  const jobs = await tx
    .selectDistinctOn([backgroundJobs.subjectId], {
      importId: backgroundJobs.subjectId,
      finishedAt: backgroundJobs.finishedAt,
      failedAt: backgroundJobs.failedAt,
      code: backgroundJobs.lastErrorCode,
    })
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.workspaceId, workspaceId),
        eq(backgroundJobs.kind, RUN_IMPORT),
        inArray(backgroundJobs.subjectId, [...importIds]),
      ),
    )
    .orderBy(backgroundJobs.subjectId, desc(backgroundJobs.createdAt));
  const rows = await tx
    .select({
      importId: importRows.importId,
      total: sql<number>`count(*)::int`,
      done: sql<number>`(count(*) filter (where ${rowDone}))::int`,
      refused: sql<number>`(count(*) filter (where not ${rowDone} and ${rowGivenUp}))::int`,
    })
    .from(importRows)
    .innerJoin(imports, and(eq(imports.workspaceId, importRows.workspaceId), eq(imports.id, importRows.importId)))
    .where(
      and(
        eq(importRows.workspaceId, workspaceId),
        inArray(importRows.importId, [...importIds]),
        sql`${importRows.plan} is not null`,
      ),
    )
    .groupBy(importRows.importId);
  const counted = new Map(rows.map((row) => [row.importId, row]));
  return new Map(
    jobs.map((job) => {
      const { total, done, refused } = counted.get(job.importId) ?? { total: 0, done: 0, refused: 0 };
      const state = job.finishedAt !== null ? "FINISHED" : job.failedAt !== null ? "STOPPED" : "RUNNING";
      return [job.importId, { state, total, done, refused, ...(state === "STOPPED" && job.code !== null ? { code: job.code } : {}) }];
    }),
  );
}
