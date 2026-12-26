import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { commands, financialEntries, financialPostings, importRows, imports } from "../db/schema.js";
import { plain } from "../imports/values.js";
import { CommandError, type CommandContext, type Tx } from "./dispatcher.js";
import { ensurePeriod, isImported, periodCodeOf } from "./periods.js";

/**
 * What an import checks again for each entry it saves (ADR-0021): the person
 * confirmed a while ago, and the month or the books may have changed since.
 * Asked also of an entry that will only wait, so it does not wait for a month
 * that can no longer take it.
 */
export async function guardImportedEntry(
  tx: Tx,
  ctx: CommandContext,
  commandId: string,
  entry: { direction: "EXPENSE" | "REVENUE"; economicDate: string; amountMinor: number; sourceReference?: string | undefined; postings: readonly { assetId?: string | undefined }[] },
): Promise<void> {
  if (!(await isImported(tx, ctx, commandId))) return;
  const periodCode = periodCodeOf(entry.economicDate);
  const period = await ensurePeriod(tx, ctx, periodCode, commandId);
  if (period.status === "LOCKED") throw new CommandError(409, "PERIOD_LOCKED", { periodCode });

  const [own] = await tx
    .select({ importId: imports.id, confirmedAt: imports.confirmedAt })
    .from(commands)
    .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
    .innerJoin(imports, and(eq(imports.workspaceId, importRows.workspaceId), eq(imports.id, importRows.importId)))
    .where(and(eq(commands.workspaceId, ctx.workspaceId), eq(commands.id, commandId)));
  if (own?.confirmedAt == null) return;
  // The same comparison as the question before the confirmation (`alreadyRecorded` in imports/expenses.ts).
  const assetIds = entry.postings.flatMap(({ assetId }) => assetId ?? []);
  const others = await tx
    .select({
      id: financialEntries.id,
      reference: financialEntries.sourceReference,
      vehicles: sql<string[]>`coalesce(array_agg(distinct ${financialPostings.assetId}::text) filter (where ${financialPostings.assetId} is not null), '{}')`,
    })
    .from(financialEntries)
    .innerJoin(commands, and(eq(commands.workspaceId, financialEntries.workspaceId), eq(commands.id, financialEntries.createdByCommandId)))
    .leftJoin(financialPostings, and(eq(financialPostings.workspaceId, financialEntries.workspaceId), eq(financialPostings.financialEntryId, financialEntries.id)))
    .leftJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
    .where(
      and(
        eq(financialEntries.workspaceId, ctx.workspaceId),
        eq(financialEntries.entryKind, "ORDINARY"),
        eq(financialEntries.direction, entry.direction),
        eq(financialEntries.economicDate, entry.economicDate),
        eq(financialEntries.amountMinor, BigInt(entry.amountMinor)),
        inArray(financialEntries.status, ["SUBMITTED", "POSTED"]),
        isNull(financialEntries.reversesEntryId),
        sql`${commands.executedAt} > ${own.confirmedAt.toISOString()}::timestamptz`,
        // Its own import may bring two equal expenses: the person said so.
        or(isNull(importRows.importId), ne(importRows.importId, own.importId)),
      ),
    )
    .groupBy(financialEntries.id);
  const twin = others.find(
    ({ reference, vehicles }) =>
      (assetIds.length === 0 || vehicles.length === 0 || vehicles.some((id) => assetIds.includes(id))) &&
      (reference === null || entry.sourceReference === undefined || plain(reference) === plain(entry.sourceReference)),
  );
  if (twin !== undefined) throw new CommandError(409, "ENTRY_RECORDED_SINCE", { entryId: twin.id });
}
