import {
  HISTORY_ENTITY_TYPES,
  type HistoryActor,
  type HistoryEntityType,
  type HistoryEventType,
  type HistoryStoryState,
  type VehicleStory,
} from "@routiq/contracts";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  activities,
  assetAvailabilityIntervals,
  financialEntries,
  operationalIssues,
  principals,
  workOrders,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { toActor } from "./actors.js";
import { encodeKeysetCursor } from "./cursor.js";
import {
  historySort,
  lineFilterSql,
  momentKey,
  readLines,
  subjectParams,
  toVehicleLine,
  visibleEventsSql,
  type HistoryContext,
  type LineFilter,
} from "./history-lines.js";
import { payerOf } from "./history-payments.js";
import { serializeMinor } from "./serialize-minor.js";
import { loadSettlementFacts } from "./settlements.js";

/**
 * A vehicle's history as stories, a page at a time. The database groups the
 * lines before it pages, so the limit counts stories: none is ever cut in two,
 * and none comes back on a later page. A story sits on the day of its newest
 * step, by when that step happened; approving, correcting or paying it later
 * moves nothing. Under a period filter it sits on its newest step in the period.
 */

/** Who finished the work, and who put an end to the story, by the last of these. */
const REPAIRED_BY: readonly HistoryEventType[] = [
  "operational_issue.resolved",
  "work_order.completed",
  "work_order.completion_submitted",
];
const ENDED_BY: readonly HistoryEventType[] = [
  "activity.cancelled",
  "financial_entry.rejected",
  "financial_entry.reversal_posted",
  "financial_entry.reversed",
  "operational_issue.dismissed",
  "work_order.cancelled",
  "work_order.rejected",
];

const APPROVED_BY: readonly HistoryEventType[] = ["financial_entry.approved"];

interface StoryRow {
  story: string;
  first_at: string;
  last_at_key: string;
  happened_on: string;
  started_on: string;
  line_count: number;
  last_event_id: string;
  opening_event_id: string | null;
  repaired_event_id: string | null;
  ended_event_id: string | null;
  approved_event_id: string | null;
  settlement_ids: string[] | null;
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
  const { about, within } = lineFilterSql(context, filter);
  // Every id a story can start from is a UUID of its own, so it settles a tie.
  const rootId = sql`split_part(g.story, ':', 2)::uuid`;
  const after =
    cursor === undefined
      ? sql``
      : sql`and (
          g.last_at < ${cursor.value}::timestamptz
          or (g.last_at = ${cursor.value}::timestamptz and ${rootId} > ${cursor.id}::uuid)
        )`;
  const types = (list: readonly string[]) => sql.join(list.map((type) => sql`${type}`), sql`, `);
  const firstId = (order: ReturnType<typeof sql>, only: ReturnType<typeof sql> = sql`true`) =>
    sql`(array_agg(e.event_id order by ${order}, e.event_id asc) filter (where ${only}))[1]`;
  const ownLine = sql`e.entity_type = split_part(e.story, ':', 1)`;
  const result = await tx.execute(sql`
    with ${events},
    placed as (
      -- A story of nothing but afterthoughts, all this caller may read of it, stands on those.
      select e.*, not e.afterwards or bool_and(e.afterwards) over (partition by e.story) as places from e
    ),
    g as (
      select e.story, min(e.sort_at) as first_at, min(e.happened_on) as started_on,
        max(e.sort_at) filter (where e.places and ${within}) as last_at,
        max(e.happened_on) filter (where e.places and ${within}) as happened_on,
        count(*)::int as line_count,
        ${firstId(sql`e.sort_at desc`, sql`e.places`)} as last_event_id,
        ${firstId(sql`e.occurred_at asc, e.sort_at asc`, sql`e.entity_type || ':' || e.entity_id = e.story`)} as opening_event_id,
        ${firstId(sql`e.occurred_at desc`, sql`e.event_type in (${types(REPAIRED_BY)})`)} as repaired_event_id,
        ${firstId(sql`e.occurred_at desc`, sql`e.event_type in (${types(ENDED_BY)}) and ${ownLine}`)} as ended_event_id,
        ${firstId(sql`e.occurred_at desc`, sql`e.event_type in (${types(APPROVED_BY)}) and ${ownLine}`)} as approved_event_id
      from placed e
      group by e.story
      having bool_or(e.places and ${within}) and bool_or(${about} and (${within} or not e.places))
    ),
    paid as (
      select s.story, array_agg(distinct ${financialEntries.settlementId})::text[] as settlement_ids
      from s
      inner join ${financialEntries}
        on ${financialEntries.workspaceId} = ${context.auth.workspaceId} and ${financialEntries.id} = s.entity_id
      where s.entity_type = 'financial_entry'
        and ${financialEntries.settlementId} is not null
        and ${financialEntries.reversesEntryId} is null
        and ${financialEntries.status} in ('SUBMITTED', 'POSTED')
      group by s.story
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
    select g.story, ${momentKey(sql`g.first_at`)} as first_at, ${momentKey(sql`g.last_at`)} as last_at_key,
      g.happened_on::text as happened_on, g.started_on::text as started_on,
      g.opening_event_id, g.repaired_event_id, g.ended_event_id, g.approved_event_id, paid.settlement_ids,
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
    left join paid on paid.story = g.story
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
  const settlements = await loadSettlementFacts(tx, context.auth.workspaceId, [
    ...new Set(page.flatMap((row) => row.settlement_ids ?? [])),
  ]);
  const shown = [
    ...new Set(
      page.flatMap((row) =>
        [
          row.last_event_id,
          row.opening_event_id,
          row.repaired_event_id,
          row.ended_event_id,
          row.approved_event_id,
        ].filter((id) => id !== null),
      ),
    ),
  ];
  const { lines } = await readLines(tx, context, { eventIds: shown, limit: Math.max(shown.length, 1) });
  const lineOf = new Map(lines.map((line) => [line.eventId, toVehicleLine(line)]));

  const stories = page.map((row): VehicleStory => {
    const last = lineOf.get(row.last_event_id);
    if (last === undefined) throw new Error(`no newest line for story ${row.story}`);
    const { state = null, offRoad = false, inHand = null } = states.get(row.root.id) ?? {};
    const actorOf = (eventId: string | null) => (eventId === null ? null : (lineOf.get(eventId)?.actor ?? null));
    return {
      id: row.story,
      root: row.root,
      kind: KIND_OF_ROOT[row.root.entityType] ?? last.kind,
      params: params.get(row.root.id) ?? {},
      state,
      offRoad,
      firstAt: new Date(row.first_at).toISOString(),
      happenedOn: row.happened_on,
      startedOn: row.started_on,
      opening: row.opening_event_id === null ? null : (lineOf.get(row.opening_event_id) ?? null),
      handledBy:
        state === "REPAIRED" || state === "BACK_ON_ROAD"
          ? actorOf(row.repaired_event_id)
          : state === "REFUSED" || state === "CANCELLED" || state === "DISMISSED"
            ? actorOf(row.ended_event_id)
            : row.root.entityType === "financial_entry"
              ? actorOf(row.approved_event_id)
              : inHand,
      payers: (row.settlement_ids ?? []).flatMap((id) => {
        const facts = settlements.get(id);
        return facts === undefined ? [] : [payerOf(facts)];
      }),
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
  /** Who has the problem in hand while it is not over. */
  inHand?: HistoryActor | null;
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
      takenByName: principals.displayName,
      sentBackAt: operationalIssues.sentBackAt,
    })
    .from(operationalIssues)
    .leftJoin(principals, eq(principals.id, operationalIssues.takenByPrincipalId))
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
    const inHand = toHandler(issue.takenBy, issue.takenByName);
    standing.set(issue.id, { offRoad, state: underWay ? repair : problemState(issue), inHand });
    if (!underWay && issue.status === "RESOLVED" && stops.length > 0 && !offRoad) {
      standing.set(issue.id, { offRoad, state: "BACK_ON_ROAD" });
    }
  }
  for (const order of orders.filter((order) => orderIds.includes(order.id))) {
    standing.set(order.id, { offRoad: false, state: repairState([order.status]) });
  }
  return standing;
}

const toHandler = (principalId: string | null, displayName: string | null): HistoryActor | null =>
  principalId === null ? null : toActor({ principalId, displayName, scope: "WORKSPACE" });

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
