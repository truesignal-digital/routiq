import {
  HISTORY_ENTITY_TYPES,
  type HistoryEntityType,
  type HistoryStoryState,
  type VehicleStory,
} from "@routiq/contracts";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import {
  activities,
  assetAvailabilityIntervals,
  financialEntries,
  operationalIssues,
  workOrders,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { encodeKeysetCursor } from "./cursor.js";
import {
  historySort,
  lineFilterSql,
  readLines,
  subjectParams,
  toVehicleLine,
  visibleEventsSql,
  type HistoryContext,
  type LineFilter,
} from "./history-lines.js";
import { serializeMinor } from "./serialize-minor.js";

/**
 * A vehicle's history as stories, a page at a time. The database groups the
 * lines before it pages, so the limit counts stories: none is ever cut in two,
 * and none comes back on a later page. A story sits where its newest line is.
 */

interface StoryRow {
  story: string;
  first_at: string;
  last_at_key: string;
  line_count: number;
  last_event_id: string;
  root_visible: boolean;
  spent_minor: string | null;
  earned_minor: string | null;
  spent_to_approve_minor: string | null;
  earned_to_approve_minor: string | null;
  currency: string | null;
}

export async function readStories(
  tx: TenantTx,
  context: HistoryContext,
  { filter, cursor, limit }: { filter: LineFilter; cursor?: { value: string; id: string } | undefined; limit: number },
): Promise<{ stories: VehicleStory[]; nextCursor: string | null }> {
  const events = visibleEventsSql(context);
  if (events === undefined) return { stories: [], nextCursor: null };
  const hit = await lineFilterSql(tx, context, filter);
  // Every id a story can start from is a UUID of its own, so it settles a tie.
  const rootId = sql`split_part(g.story, ':', 2)::uuid`;
  const after =
    cursor === undefined
      ? sql``
      : sql`and (
          g.last_at < ${cursor.value}::timestamptz
          or (g.last_at = ${cursor.value}::timestamptz and ${rootId} > ${cursor.id}::uuid)
        )`;
  const key = (column: SQL) =>
    sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const result = await tx.execute(sql`
    with ${events},
    g as (
      select e.story, min(e.occurred_at) as first_at, max(e.occurred_at) as last_at,
        count(*)::int as line_count,
        (array_agg(e.event_id order by e.occurred_at desc, e.event_id asc))[1] as last_event_id
      from e
      group by e.story
      having bool_or(${hit})
    ),
    money as (
      select s.story, count(distinct s.currency) as currencies, min(s.currency) as currency,
        sum(s.spent_minor)::bigint as spent_minor, sum(s.earned_minor)::bigint as earned_minor,
        sum(s.spent_to_approve_minor)::bigint as spent_to_approve_minor,
        sum(s.earned_to_approve_minor)::bigint as earned_to_approve_minor
      from s
      where coalesce(s.spent_minor, s.earned_minor, s.spent_to_approve_minor, s.earned_to_approve_minor) is not null
      group by s.story
    )
    select g.story, ${key(sql`g.first_at`)} as first_at, ${key(sql`g.last_at`)} as last_at_key,
      g.line_count, g.last_event_id,
      exists (select 1 from s where s.entity_type || ':' || s.entity_id = g.story) as root_visible,
      -- Two currencies do not add up.
      case when money.currencies = 1 then money.spent_minor::text end as spent_minor,
      case when money.currencies = 1 then money.earned_minor::text end as earned_minor,
      case when money.currencies = 1 then money.spent_to_approve_minor::text end as spent_to_approve_minor,
      case when money.currencies = 1 then money.earned_to_approve_minor::text end as earned_to_approve_minor,
      case when money.currencies = 1 then money.currency end as currency
    from g
    left join money on money.story = g.story
    where true ${after}
    order by g.last_at desc, ${rootId} asc
    limit ${limit + 1}
  `);
  const rows = result.rows as unknown as StoryRow[];
  const page = rows.slice(0, limit).map((row) => ({ ...row, root: rootOf(row.story) }));

  const roots = page.flatMap(({ root_visible: visible, root }) => {
    const type = HISTORY_ENTITY_TYPES.find((known) => known === root.entityType);
    return visible && type !== undefined ? [{ entity_type: type, entity_id: root.id }] : [];
  });
  const params = await subjectParams(tx, context.auth.workspaceId, roots);
  const states = await storyStates(tx, context.auth.workspaceId, roots);
  const { lines } = await readLines(tx, context, {
    eventIds: page.map((row) => row.last_event_id),
    limit: limit,
  });
  const lineOf = new Map(lines.map((line) => [line.eventId, toVehicleLine(line)]));

  const stories = page.map((row): VehicleStory => {
    const last = lineOf.get(row.last_event_id);
    if (last === undefined) throw new Error(`no newest line for story ${row.story}`);
    const { state = null, offRoad = false } = states.get(row.root.id) ?? {};
    return {
      id: row.story,
      root: row.root,
      kind: KIND_OF_ROOT[row.root.entityType] ?? last.kind,
      params: params.get(row.root.id) ?? {},
      state,
      offRoad,
      firstAt: new Date(row.first_at).toISOString(),
      last,
      lineCount: row.line_count,
      spentMinor: minorOrNull(row.spent_minor),
      earnedMinor: minorOrNull(row.earned_minor),
      spentToApproveMinor: minorOrNull(row.spent_to_approve_minor),
      earnedToApproveMinor: minorOrNull(row.earned_to_approve_minor),
      currency: row.currency,
    };
  });
  const lastRow = page[page.length - 1];
  return {
    stories,
    nextCursor:
      rows.length > limit && lastRow ? encodeKeysetCursor(historySort, lastRow.last_at_key, lastRow.root.id) : null,
  };
}

const minorOrNull = (value: string | null): number | null => (value === null ? null : serializeMinor(BigInt(value)));

function rootOf(story: string): { entityType: string; id: string } {
  const [entityType = "", id = ""] = story.split(":");
  return { entityType, id };
}

/** A story keeps its root's kind whatever its newest line is about: a repair paid today is still a repair. */
const KIND_OF_ROOT: Partial<Record<string, VehicleStory["kind"]>> = {
  activity: "TRIPS",
  operational_issue: "MAINTENANCE",
  work_order: "MAINTENANCE",
};

interface StoryStanding {
  state: HistoryStoryState | null;
  offRoad: boolean;
}

const TRIP_STATES = {
  PLANNED: "PLANNED",
  OPEN: "UNDER_WAY",
  CLOSED: "CLOSED",
  CANCELLED: "CANCELLED",
} as const satisfies Record<(typeof activities.$inferSelect)["status"], HistoryStoryState>;

const ENTRY_STATES = {
  SUBMITTED: "WAITS_APPROVAL",
  POSTED: null,
  REJECTED: "REFUSED",
  REVERSED: "CANCELLED",
} as const satisfies Record<(typeof financialEntries.$inferSelect)["status"], HistoryStoryState | null>;

/**
 * A problem with no repair under way. A repair sent back opens its problem
 * again, and the story says so until somebody takes it.
 */
function problemState({
  status,
  takenBy,
  sentBackAt,
}: {
  status: (typeof operationalIssues.$inferSelect)["status"];
  takenBy: string | null;
  sentBackAt: Date | null;
}): HistoryStoryState {
  if (status === "RESOLVED") return "REPAIRED";
  if (status === "DISMISSED") return "DISMISSED";
  if (takenBy !== null) return "TAKEN";
  return sentBackAt === null ? "REPORTED" : "SENT_BACK";
}

/** Where each story stands now, from the records themselves rather than from their events. */
async function storyStates(
  tx: TenantTx,
  workspaceId: string,
  roots: ReadonlyArray<{ entity_type: HistoryEntityType; entity_id: string }>,
): Promise<Map<string, StoryStanding>> {
  const standing = new Map<string, StoryStanding>();
  const idsOf = (type: HistoryEntityType) =>
    roots.filter((root) => root.entity_type === type).map((root) => root.entity_id);

  const tripIds = idsOf("activity");
  if (tripIds.length > 0) {
    for (const trip of await tx
      .select({ id: activities.id, status: activities.status })
      .from(activities)
      .where(and(eq(activities.workspaceId, workspaceId), inArray(activities.id, tripIds)))) {
      standing.set(trip.id, { state: TRIP_STATES[trip.status], offRoad: false });
    }
  }

  const entryIds = idsOf("financial_entry");
  if (entryIds.length > 0) {
    for (const entry of await tx
      .select({ id: financialEntries.id, status: financialEntries.status })
      .from(financialEntries)
      .where(and(eq(financialEntries.workspaceId, workspaceId), inArray(financialEntries.id, entryIds)))) {
      standing.set(entry.id, { state: ENTRY_STATES[entry.status], offRoad: false });
    }
  }

  const issueIds = idsOf("operational_issue");
  const orderIds = idsOf("work_order");
  if (issueIds.length === 0 && orderIds.length === 0) return standing;
  const issues = issueIds.length === 0 ? [] : await tx
    .select({
      id: operationalIssues.id,
      status: operationalIssues.status,
      takenBy: operationalIssues.takenByPrincipalId,
      sentBackAt: operationalIssues.sentBackAt,
    })
    .from(operationalIssues)
    .where(and(eq(operationalIssues.workspaceId, workspaceId), inArray(operationalIssues.id, issueIds)));
  const intervals = issueIds.length === 0 ? [] : await tx
    .select({ issueId: assetAvailabilityIntervals.openedByIssueId, closedAt: assetAvailabilityIntervals.closedAt })
    .from(assetAvailabilityIntervals)
    .where(
      and(
        eq(assetAvailabilityIntervals.workspaceId, workspaceId),
        inArray(assetAvailabilityIntervals.openedByIssueId, issueIds),
      ),
    );
  const orders = await tx
    .select({ id: workOrders.id, issueId: workOrders.issueId, status: workOrders.status })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.workspaceId, workspaceId),
        or(
          issueIds.length > 0 ? inArray(workOrders.issueId, issueIds) : undefined,
          orderIds.length > 0 ? inArray(workOrders.id, orderIds) : undefined,
        ),
      ),
    );

  for (const issue of issues) {
    const stops = intervals.filter((interval) => interval.issueId === issue.id);
    const offRoad = stops.some((interval) => interval.closedAt === null);
    const repair = repairState(orders.filter((order) => order.issueId === issue.id).map((order) => order.status));
    const underWay = repair === "WAITS_APPROVAL" || repair === "BEING_REPAIRED";
    standing.set(issue.id, { offRoad, state: underWay ? repair : problemState(issue) });
    if (!underWay && issue.status === "RESOLVED" && stops.length > 0 && !offRoad) {
      standing.set(issue.id, { offRoad, state: "BACK_ON_ROAD" });
    }
  }
  for (const order of orders.filter((order) => orderIds.includes(order.id))) {
    standing.set(order.id, { offRoad: false, state: repairState([order.status]) });
  }
  return standing;
}

type OrderStatus = (typeof workOrders.$inferSelect)["status"];

/** The repairs of one problem as one state: work still open speaks first, then work done. */
function repairState(statuses: readonly OrderStatus[]): HistoryStoryState | null {
  const has = (...wanted: OrderStatus[]) => statuses.some((status) => wanted.includes(status));
  if (has("SUBMITTED", "COMPLETION_SUBMITTED")) return "WAITS_APPROVAL";
  if (has("APPROVED")) return "BEING_REPAIRED";
  if (has("COMPLETED")) return "REPAIRED";
  if (has("REJECTED")) return "REFUSED";
  if (has("CANCELLED")) return "CANCELLED";
  return null;
}
