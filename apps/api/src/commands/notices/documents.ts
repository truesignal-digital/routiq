import { DOCUMENT_EXPIRING_WINDOW_DAYS, TODO_ROLES } from "@routiq/contracts";
import { and, between, eq, ne, notInArray, sql, type SQL } from "drizzle-orm";
import { assets, categories, commands, documents } from "../../db/schema.js";
import { coversBranch } from "../../reads/active-members.js";
import { addDays } from "../../reads/business-date.js";
import { DAILY_LOOKBACK_DAYS, registerDailyCheck, type DailyLook, type DailyNotice } from "./daily.js";
import { registerBranchFollower, registerNoticeRules } from "./registry.js";

/** No new operational records after these (§4.1), so nothing on them waits. */
const DISPOSED = ["SOLD", "RETIRED", "WRITTEN_OFF"] as const;

function renewedSql(workspaceId: SQL | string, documentId: SQL): SQL {
  return sql`exists (
    select 1 from documents newer
    where newer.workspace_id = ${workspaceId} and newer.supersedes_document_id = ${documentId}
  )`;
}

function stillExpires(workspaceId: string): SQL {
  return sql`exists (
    select 1 from documents held
    inner join assets vehicle on vehicle.workspace_id = held.workspace_id and vehicle.id = held.asset_id
    where held.workspace_id = ${workspaceId}
      and held.id = "notifications"."entity_id"
      and vehicle.lifecycle_status not in (${sql.join(DISPOSED.map((status) => sql`${status}`), sql`, `)})
      and not ${renewedSql(workspaceId, sql`held.id`)}
  )`;
}

/**
 * A document tells its readers twice: on entering its last 30 days, and on its
 * last day of validity. The same people, days and vehicles as the To do list.
 */
async function expiring({ tx, workspaceId, day, timezone, members }: DailyLook): Promise<DailyNotice[]> {
  const from = addDays(day, -DAILY_LOOKBACK_DAYS);
  const recordedOn = sql`(${documents.createdAt} at time zone ${timezone})::date`;
  // Recorded inside its last 30 days, it enters them that day.
  const entersOn = sql`greatest(${documents.expiresAt} - ${DOCUMENT_EXPIRING_WINDOW_DAYS}::int, ${recordedOn})`;
  const rows = await tx
    .select({
      id: documents.id,
      expiresAt: sql<string>`${documents.expiresAt}::text`,
      code: documents.documentTypeCode,
      labelFr: categories.labelFr,
      labelEn: categories.labelEn,
      assetId: assets.id,
      assetCode: assets.assetCode,
      branchId: assets.branchId,
      entered: sql<boolean>`${documents.expiresAt} > ${day}::date and ${entersOn} between ${from}::date and ${day}::date`,
      lastDay: sql<boolean>`${documents.expiresAt} between ${from}::date and ${day}::date and ${recordedOn} <= ${documents.expiresAt}`,
    })
    .from(documents)
    .innerJoin(assets, and(eq(assets.workspaceId, documents.workspaceId), eq(assets.id, documents.assetId)))
    .innerJoin(
      commands,
      and(eq(commands.workspaceId, documents.workspaceId), eq(commands.id, documents.createdByCommandId)),
    )
    .leftJoin(
      categories,
      and(
        eq(categories.workspaceId, documents.workspaceId),
        eq(categories.kind, "DOCUMENT_TYPE"),
        eq(categories.code, documents.documentTypeCode),
      ),
    )
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        between(documents.expiresAt, from, addDays(day, DOCUMENT_EXPIRING_WINDOW_DAYS)),
        notInArray(assets.lifecycleStatus, [...DISPOSED]),
        sql`not ${renewedSql(workspaceId, sql`${documents.id}`)}`,
        // Imported history tells nobody, as in `writeNotices`.
        ne(commands.origin, "CSV_IMPORT"),
      ),
    );

  const readers = members.filter((member) => TODO_ROLES.DOCUMENT_EXPIRING.some((role) => role === member.role));
  return rows.flatMap((row): DailyNotice[] =>
    row.entered || row.lastDay
      ? [
          {
            event: row.lastDay ? "DOCUMENT_LAST_DAY" : "DOCUMENT_EXPIRING",
            entityType: "document",
            entityId: row.id,
            branchId: row.branchId,
            moment: row.expiresAt,
            facts: {
              assetId: row.assetId,
              assetCode: row.assetCode,
              documentTypeLabelFr: row.labelFr ?? row.code,
              documentTypeLabelEn: row.labelEn ?? row.code,
              expiresAt: row.expiresAt,
            },
            recipients: readers.filter((member) => coversBranch(member, row.branchId)),
          },
        ]
      : [],
  );
}

registerDailyCheck({
  module: "DOCUMENTS",
  stillStands: { DOCUMENT_EXPIRING: stillExpires, DOCUMENT_LAST_DAY: stillExpires },
  look: expiring,
});

registerNoticeRules("document", {
  // The event is about the new document; what it ends is the one it replaces.
  "document.renewed": {
    settles: ({ afterState }) => ({
      entityId: (afterState as { supersedesDocumentId: string }).supersedesDocumentId,
      events: ["DOCUMENT_EXPIRING", "DOCUMENT_LAST_DAY"],
    }),
  },
});

/**
 * A document is where its vehicle is. The new branch's readers are not asked
 * here: the next daily check tells them what came up in its look-back.
 */
registerBranchFollower("asset", "asset.assigned", async ({ tx, ctx, event }) => {
  const held = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.assetId, event.entityId)));
  return held.map(({ id }) => ({ entityType: "document", entityId: id }));
});
