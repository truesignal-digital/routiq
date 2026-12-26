import type { EntryEvidenceFile, RecordArtifact } from "@routiq/contracts";
import { REFERENCE_PAYMENT_METHODS } from "@routiq/domain";
import { and, asc, eq, inArray, isNull, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import {
  auditEvents,
  categories,
  commandSourceArtifacts,
  commands,
  financialEntries,
  financialPostings,
  principals,
  sourceArtifacts,
} from "../db/schema.js";
import type { AuthContext } from "../auth/types.js";
import type { TenantTx } from "../db/tenant.js";
import { toActor } from "./actors.js";
import { readableEntrySql } from "./money-scope.js";
import { commandArtifacts } from "./record-artifacts.js";

/**
 * An entry's evidence, read without a link table (PLAN §1.7): the files of the
 * command that recorded it, plus those of every `attach-evidence` call — found
 * through its audit event, whose `command_id` is the call's receipt. Both walks
 * are indexed (the audit index; `command_artifacts_uq` on command then file).
 *
 * The SQL here mirrors `entryEvidenceState` in @routiq/domain for WHERE clauses;
 * selects compute the state in TypeScript from `entryArtifactCountSql` so the
 * rule is written once where it can be. entry-evidence.test.ts holds the pair
 * together. Every fragment correlates on the unaliased `financial_entries`.
 */

export const EVIDENCE_ATTACHED_EVENT = "financial_entry.evidence_attached";

/**
 * A column of the outer entry, always written with its table. Drizzle drops
 * the table name when the outer select reads `financial_entries` alone, and a
 * bare name inside a subquery binds to the subquery's own table first (#483).
 */
function outerEntry(column: AnyColumn): SQL {
  return sql`${sql.identifier("financial_entries")}.${sql.identifier(column.name)}`;
}

/** The receipts of every `attach-evidence` call on the outer entry. */
function attachCommandIdsSql(): SQL {
  return sql`select ${auditEvents.commandId} from ${auditEvents}
    where ${auditEvents.workspaceId} = ${outerEntry(financialEntries.workspaceId)}
      and ${auditEvents.entityType} = 'financial_entry'
      and ${auditEvents.entityId} = ${outerEntry(financialEntries.id)}
      and ${auditEvents.eventType} = ${EVIDENCE_ATTACHED_EVENT}`;
}

/** Distinct files linked to the outer entry. */
export function entryArtifactCountSql(): SQL<number> {
  return sql<number>`(
    select count(distinct ${commandSourceArtifacts.artifactId})::int
    from ${commandSourceArtifacts}
    where ${commandSourceArtifacts.workspaceId} = ${outerEntry(financialEntries.workspaceId)}
      and (
        ${commandSourceArtifacts.commandId} = ${outerEntry(financialEntries.createdByCommandId)}
        or ${commandSourceArtifacts.commandId} in (${attachCommandIdsSql()})
      )
  )`;
}

/** The outer entry's category evidence policy, whatever the query joined. */
function evidencePolicySql(): SQL {
  return sql`(
    select ${categories.evidencePolicy} from ${categories}
    where ${categories.workspaceId} = ${outerEntry(financialEntries.workspaceId)}
      and ${categories.id} = ${outerEntry(financialEntries.categoryId)}
  )`;
}

/** Whether the import job recorded the outer entry from a row of a file. */
export function entryImportedSql(): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${commands}
    where ${commands.workspaceId} = ${outerEntry(financialEntries.workspaceId)}
      and ${commands.id} = ${outerEntry(financialEntries.createdByCommandId)}
      and ${commands.importRowId} is not null
  )`;
}

/** `entryEvidenceState` as a SQL expression over the outer entry. */
export function entryEvidenceStateSql(): SQL<string> {
  return sql<string>`case
    when ${entryArtifactCountSql()} >= 1 then 'SUPPLIED'
    when ${evidencePolicySql()} = 'NO_RECEIPT_EXPECTED' then 'NOT_EXPECTED'
    when ${inArray(financialEntries.paymentMethod, [...REFERENCE_PAYMENT_METHODS])}
      and ${financialEntries.paymentReference} is not null then 'PAYMENT_REFERENCE'
    when ${entryImportedSql()} then 'IMPORTED'
    else 'NOT_SUPPLIED'
  end`;
}

/**
 * Still waiting for paperwork: posted or waiting for approval (never rejected
 * or cancelled), NOT_SUPPLIED, and not a reversal — a reversal needs no
 * receipt of its own (#473) — nor an allocation entry, which moved no money
 * (#758). The one definition every count of missing
 * receipts shares; each caller adds its own period. The client's copy is
 * `missingReceipt` in apps/web/src/vehicle/flow.ts.
 */
export function entryEvidenceMissingSql(): SQL {
  return sql`(${financialEntries.status} in ('POSTED', 'SUBMITTED')
    and ${financialEntries.entryKind} = 'ORDINARY'
    and ${entryEvidenceStateSql()} = 'NOT_SUPPLIED'
    and ${financialEntries.reversesEntryId} is null)`;
}

/**
 * Whether any line of the entry is NOT a work-order cost. The workshop's reach
 * into an entry — attaching its paperwork, downloading it — stops at entries
 * whose every line is an expense naming a work order (`readableEntrySql`).
 */
export async function hasPostingWithoutWorkOrder(
  tx: TenantTx,
  workspaceId: string,
  entryId: string,
): Promise<boolean> {
  const [unattributed] = await tx
    .select({ id: financialPostings.id })
    .from(financialPostings)
    .where(
      and(
        eq(financialPostings.workspaceId, workspaceId),
        eq(financialPostings.financialEntryId, entryId),
        or(isNull(financialPostings.workOrderId), ne(financialPostings.direction, "EXPENSE")),
      ),
    )
    .limit(1);
  return unattributed !== undefined;
}

/**
 * The files behind one entry, oldest first, each once: a file linked by both
 * the recording call and a later attach keeps its first appearance.
 */
export async function entryEvidenceFiles(
  tx: TenantTx,
  workspaceId: string,
  entry: { id: string; createdByCommandId: string },
): Promise<EntryEvidenceFile[]> {
  const attachCalls = tx
    .select({ commandId: auditEvents.commandId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, workspaceId),
        eq(auditEvents.entityType, "financial_entry"),
        eq(auditEvents.entityId, entry.id),
        eq(auditEvents.eventType, EVIDENCE_ATTACHED_EVENT),
      ),
    );

  const rows = await tx
    .select({
      artifactId: commandSourceArtifacts.artifactId,
      commandId: commandSourceArtifacts.commandId,
      mimeType: sourceArtifacts.mimeType,
      sizeBytes: sourceArtifacts.sizeBytes,
      originalFileName: sourceArtifacts.originalFileName,
      sha256: sourceArtifacts.sha256,
      attachedAt: commands.executedAt,
      principalId: commands.tenantActorPrincipalId,
      displayName: principals.displayName,
      scope: commands.scope,
    })
    .from(commandSourceArtifacts)
    .innerJoin(
      sourceArtifacts,
      and(
        eq(sourceArtifacts.workspaceId, commandSourceArtifacts.workspaceId),
        eq(sourceArtifacts.id, commandSourceArtifacts.artifactId),
      ),
    )
    .innerJoin(
      commands,
      and(
        eq(commands.workspaceId, commandSourceArtifacts.workspaceId),
        eq(commands.id, commandSourceArtifacts.commandId),
      ),
    )
    .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
    .where(
      and(
        eq(commandSourceArtifacts.workspaceId, workspaceId),
        or(
          eq(commandSourceArtifacts.commandId, entry.createdByCommandId),
          inArray(commandSourceArtifacts.commandId, attachCalls),
        ),
      ),
    )
    .orderBy(asc(commands.executedAt), asc(commandSourceArtifacts.artifactId));

  const seen = new Set<string>();
  const files: EntryEvidenceFile[] = [];
  for (const row of rows) {
    if (seen.has(row.artifactId)) continue;
    seen.add(row.artifactId);
    files.push({
      artifactId: row.artifactId,
      mimeType: row.mimeType,
      sizeBytes: Number(row.sizeBytes),
      originalFileName: row.originalFileName,
      sha256: row.sha256,
      attachedAt: row.attachedAt.toISOString(),
      attachedBy: toActor(row),
      via: row.commandId === entry.createdByCommandId ? "RECORDED" : "ATTACHED",
    });
  }
  return files;
}

/**
 * The files behind several entries, each once per entry, only for the entries
 * whose files the caller may open: the check the download route makes.
 */
export async function readableEntryFiles(
  tx: TenantTx,
  auth: AuthContext,
  entryIds: readonly string[],
): Promise<Map<string, RecordArtifact[]>> {
  if (entryIds.length === 0) return new Map();
  const entries = await tx
    .select({ id: financialEntries.id, commandId: financialEntries.createdByCommandId })
    .from(financialEntries)
    .where(and(inArray(financialEntries.id, [...new Set(entryIds)]), readableEntrySql(auth)));
  if (entries.length === 0) return new Map();
  const attachCalls = await tx
    .select({ id: auditEvents.entityId, commandId: auditEvents.commandId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.workspaceId, auth.workspaceId),
        eq(auditEvents.entityType, "financial_entry"),
        inArray(auditEvents.entityId, entries.map((entry) => entry.id)),
        eq(auditEvents.eventType, EVIDENCE_ATTACHED_EVENT),
      ),
    )
    .orderBy(asc(auditEvents.occurredAt), asc(auditEvents.id));
  const calls = [...entries, ...attachCalls];
  const byCommand = await commandArtifacts(tx, auth.workspaceId, calls.map((call) => call.commandId));
  const files = new Map<string, Map<string, RecordArtifact>>();
  for (const { id, commandId } of calls) {
    const own = files.get(id) ?? new Map<string, RecordArtifact>();
    for (const file of byCommand.get(commandId) ?? []) if (!own.has(file.artifactId)) own.set(file.artifactId, file);
    files.set(id, own);
  }
  return new Map([...files].map(([id, own]) => [id, [...own.values()]]));
}
