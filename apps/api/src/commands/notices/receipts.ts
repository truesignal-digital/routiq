import { and, eq, ne, sql } from "drizzle-orm";
import { categories, commands, financialEntries } from "../../db/schema.js";
import { coversBranch } from "../../reads/active-members.js";
import { evidenceStillDueSql } from "../../reads/asset-attention.js";
import { addDays } from "../../reads/business-date.js";
import { entriesOutsideRepairs, EVIDENCE_ATTACHED_EVENT } from "../../reads/entry-evidence.js";
import { DAILY_LOOKBACK_DAYS, registerDailyCheck, type DailyLook, type DailyNotice } from "./daily.js";
import { mayReadDirection, repairsPaidBy } from "./finance.js";
import { registerNoticeRules } from "./registry.js";

/**
 * An entry with no receipt the day after it was recorded: tells whoever recorded it, once.
 * A technician may add one only to a repair's costs (`attach-evidence`), so is told of nothing else.
 */
async function missing({ tx, workspaceId, day, timezone, members }: DailyLook): Promise<DailyNotice[]> {
  const rows = await tx
    .select({
      id: financialEntries.id,
      branchId: financialEntries.branchId,
      number: financialEntries.entryNumber,
      direction: financialEntries.direction,
      amountMinor: financialEntries.amountMinor,
      currency: financialEntries.currency,
      description: financialEntries.description,
      categoryLabelFr: categories.labelFr,
      categoryLabelEn: categories.labelEn,
      recorderId: commands.tenantActorPrincipalId,
    })
    .from(financialEntries)
    .innerJoin(
      categories,
      and(eq(categories.workspaceId, financialEntries.workspaceId), eq(categories.id, financialEntries.categoryId)),
    )
    .innerJoin(
      commands,
      and(
        eq(commands.workspaceId, financialEntries.workspaceId),
        eq(commands.id, financialEntries.createdByCommandId),
      ),
    )
    .where(
      and(
        eq(financialEntries.workspaceId, workspaceId),
        sql`(${financialEntries.createdAt} at time zone ${timezone})::date
          between ${addDays(day, -DAILY_LOOKBACK_DAYS)}::date and ${addDays(day, -1)}::date`,
        evidenceStillDueSql(),
        // Imported history tells nobody, as in `writeNotices`.
        ne(commands.origin, "CSV_IMPORT"),
      ),
    );

  const ids = rows.map((row) => row.id);
  const repairs = await repairsPaidBy(tx, workspaceId, ids);
  const outsideRepairs = await entriesOutsideRepairs(tx, workspaceId, ids);
  return rows.map(({ id, branchId, recorderId, amountMinor, ...facts }) => ({
    event: "RECEIPT_MISSING",
    entityType: "financial_entry",
    entityId: id,
    branchId,
    moment: "once",
    facts: { ...facts, amountMinor: Number(amountMinor), repair: repairs.get(id) ?? null },
    recipients: members.filter(
      (member) =>
        member.principalId === recorderId &&
        coversBranch(member, branchId) &&
        mayReadDirection(member.role, facts.direction) &&
        !(member.role === "TECHNICIAN" && outsideRepairs.has(id)),
    ),
  }));
}

registerDailyCheck({
  module: "FINANCE",
  stillStands: {
    RECEIPT_MISSING: (workspaceId) => sql`exists (
      select 1 from financial_entries
      where "financial_entries"."workspace_id" = ${workspaceId}
        and "financial_entries"."id" = "notifications"."entity_id"
        and ${evidenceStillDueSql()}
    )`,
  },
  look: missing,
});

registerNoticeRules("financial_entry", {
  // The receipt is what was missing; an approval that waits still waits.
  [EVIDENCE_ATTACHED_EVENT]: { settles: ({ entityId }) => ({ entityId, events: ["RECEIPT_MISSING"] }) },
});
