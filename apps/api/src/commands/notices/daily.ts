import type { ModuleCode, NotificationEvent, NotificationFacts } from "@routiq/contracts";
import { and, eq, isNull, not, sql, type SQL } from "drizzle-orm";
import { notifications } from "../../db/schema.js";
import type { TenantTx } from "../../db/tenant.js";
import { activeMembers, type Member } from "../../reads/active-members.js";
import { enabledModuleSet } from "../../reads/read-gate.js";
import { workspaceTimezone } from "../../reads/workspace-day.js";
import type { TimeNotice } from "./events.js";

/**
 * How far back a check still tells what it missed. Long enough for a server
 * that was off over a holiday; short enough that a company's first check does
 * not list every old document (ADR-0023). The To do list holds the older ones.
 */
export const DAILY_LOOKBACK_DAYS = 7;

/** Rows in one insert: Postgres takes 65,535 values a statement. */
const INSERT_ROWS = 1_000;

export type DailyNotice = {
  [E in TimeNotice]: {
    event: E;
    entityType: string;
    entityId: string;
    branchId: string;
    /** What makes it one notice and not one a day. */
    moment: string;
    facts: NotificationFacts<E>;
    recipients: readonly Member[];
  };
}[TimeNotice];

export interface DailyLook {
  tx: TenantTx;
  workspaceId: string;
  /** The company's local day, as YYYY-MM-DD. */
  day: string;
  timezone: string;
  members: readonly Member[];
}

export interface DailyCheck {
  module: ModuleCode;
  /**
   * The kinds it writes, each with what must still hold for one to stay open,
   * asked over the outer `notifications` row.
   */
  stillStands: Partial<Record<TimeNotice, (workspaceId: string) => SQL>>;
  /** What to tell on this day. Reads the records, never what an earlier check did. */
  look(on: DailyLook): Promise<DailyNotice[]>;
}

const checks: DailyCheck[] = [];

/** How a module tells what time alone brings to its records, as `registerNoticeRules` does for commands. */
export function registerDailyCheck(check: DailyCheck): void {
  checks.push(check);
}

/**
 * Writes one company's notices for one day (#756, ADR-0023): no command and no
 * actor. Running twice writes nothing new, and a missed day is told by the next.
 */
export async function writeDailyNotices(tx: TenantTx, workspaceId: string, day: string): Promise<number> {
  const timezone = await workspaceTimezone(tx, workspaceId);
  const modules = await enabledModuleSet(tx, workspaceId);
  const members = await activeMembers(tx, workspaceId);

  let written = 0;
  // Sequential: one transaction owns one connection.
  for (const check of checks) {
    for (const [event, stands] of Object.entries(check.stillStands)) {
      await settleEnded(tx, workspaceId, event as NotificationEvent, stands(workspaceId));
    }
    if (!modules.has(check.module)) continue;
    const rows = (await check.look({ tx, workspaceId, day, timezone, members })).flatMap(({ recipients, ...notice }) =>
      recipients.map(({ membershipId }) => ({ ...notice, workspaceId, membershipId })),
    );
    // Two runs of one company at once must meet the unique index in the same order, or they deadlock.
    rows.sort((a, b) => compareKeys(noticeKey(a), noticeKey(b)));
    for (let start = 0; start < rows.length; start += INSERT_ROWS) {
      const added = await tx
        .insert(notifications)
        .values(rows.slice(start, start + INSERT_ROWS))
        .onConflictDoNothing()
        .returning({ id: notifications.id });
      written += added.length;
    }
  }
  return written;
}

function noticeKey(row: { membershipId: string; event: string; entityId: string; moment: string }): string {
  return [row.membershipId, row.event, row.entityId, row.moment].join(" ");
}

const compareKeys = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Closes what ended without a command that names it, such as a month that was closed. */
async function settleEnded(tx: TenantTx, workspaceId: string, event: NotificationEvent, stands: SQL): Promise<void> {
  await tx
    .update(notifications)
    .set({ settledAt: sql`now()` })
    .where(
      and(
        eq(notifications.workspaceId, workspaceId),
        eq(notifications.event, event),
        isNull(notifications.settledAt),
        not(stands),
      ),
    );
}
