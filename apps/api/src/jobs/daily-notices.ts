import { sql } from "drizzle-orm";
import { writeDailyNotices } from "../commands/notices/daily.js";
import { inWorkspace } from "../db/tenant.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { dayStartSql, workspaceTimezone } from "../reads/workspace-day.js";
import type { JobDefinition } from "./job.js";

/** Nobody is told anything at midnight. */
const FROM_HOUR = 6;

/**
 * What time alone brings, once per company and local day (ADR-0023). It checks
 * the day it runs on, not the day it was added for, so one that waited over a
 * night the server was off tells what is true now.
 */
export const dailyNoticesJob: JobDefinition = {
  kind: "daily-notices",
  daily: true,
  step: ({ db, workspaceId }) =>
    inWorkspace(db, workspaceId, async (tx) => {
      const timezone = await workspaceTimezone(tx, workspaceId);
      const day = currentBusinessDate(new Date(), timezone);
      const opens = sql`${dayStartSql(day, timezone)} + ${FROM_HOUR} * interval '1 hour'`;
      const { rows } = await tx.execute<{ opens: string; early: boolean }>(
        sql`select extract(epoch from ${opens})::text as opens, now() < ${opens} as early`,
      );
      if (rows[0]!.early) return { state: "again", at: new Date(Number(rows[0]!.opens) * 1000) };
      await writeDailyNotices(tx, workspaceId, day);
      return { state: "finished" };
    }),
};
