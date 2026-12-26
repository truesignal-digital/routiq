import {
  MAINTENANCE_INBOX_SECTIONS,
  maintenanceInboxQuery,
  type MaintenanceInbox,
  type MaintenanceInboxItem,
  type MaintenanceInboxSectionCode,
  type NextStep,
} from "@routiq/contracts";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import { completionStandsSql, ISSUE_CLOSURE_EVENTS, WORK_ORDER_COMPLETION_EVENTS } from "../commands/work-order-lookup.js";
import type { Db } from "../db/client.js";
import { assetAvailabilityIntervals, assets, commands, operationalIssues, workOrders } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { eventPrincipals } from "./actors.js";
import { ANY_ROLE, defineRead } from "./define-read.js";
import {
  issueAwaitsReleaseSql,
  issueItems,
  issueSentBackSql,
  selectIssues,
  selectWorkOrders,
  vehicleScope,
  workOrderItems,
} from "./maintenance-rows.js";
import { stepsFor } from "./next-step.js";
import { invalidRequest } from "./read-gate.js";
import { issueUnplannedSql } from "./unplanned-issues.js";

const DONE_WINDOW_DAYS = 7;
/** The lists hold the rest; an inbox nobody could read to the end is no inbox. */
const SECTION_LIMIT = 50;

interface Entry extends Record<string, unknown> {
  section: MaintenanceInboxSectionCode;
  issue_id: string | null;
  work_order_id: string | null;
  release_blocked: boolean;
  total: number;
}

/**
 * Which section each problem and repair belongs to, in reading order. A record
 * is in one section only: a problem with a live repair is that repair's row.
 * `urgency` sorts first, then `at`, in seconds, negated where the newest leads.
 */
async function findEntries(tx: TenantTx, auth: AuthContext, branchId: string | undefined): Promise<Entry[]> {
  const inScope = sql`(select ${assets.id} from ${assets}
    where ${and(eq(assets.workspaceId, auth.workspaceId), ...vehicleScope(auth, branchId))})`;
  const mine = sql`${operationalIssues.takenByPrincipalId} = ${auth.principalId}`;
  const seconds = (at: SQL) => sql`extract(epoch from ${at})`;
  const serious = sql`(case when ${operationalIssues.safetyCritical} then 0 else 1 end)`;
  // Orders of this problem, as a subquery that must not capture the outer one.
  const lastOrder = (statuses: SQL) => sql`(select o.id from ${workOrders} o
    where o.workspace_id = ${operationalIssues.workspaceId} and o.issue_id = ${operationalIssues.id}
      and o.status in (${statuses})
    order by o.number desc limit 1)`;
  const hasLiveOrder = sql`exists (select 1 from ${workOrders} o
    where o.workspace_id = ${operationalIssues.workspaceId} and o.issue_id = ${operationalIssues.id}
      and o.status in ('SUBMITTED', 'APPROVED', 'COMPLETION_SUBMITTED'))`;
  const blocked = sql`exists (select 1 from ${operationalIssues} other
    where other.workspace_id = ${operationalIssues.workspaceId} and other.asset_id = ${operationalIssues.assetId}
      and other.id <> ${operationalIssues.id} and other.status = 'OPEN' and other.safety_critical)`;
  const backOnRoadAt = sql`(select max(i.closed_at) from ${assetAvailabilityIntervals} i
    where i.workspace_id = ${operationalIssues.workspaceId} and i.opened_by_issue_id = ${operationalIssues.id})`;
  // Coalesced: a repair with no problem behind it has nobody to wait for.
  const unclaimed = sql`coalesce(${issueSentBackSql} and ${operationalIssues.takenByPrincipalId} is null, false)`;
  const doneSince = sql`now() - make_interval(days => ${DONE_WINDOW_DAYS}::int)`;
  const repairDoneAt = sql`greatest(${workOrders.completedAt}, ${backOnRoadAt})`;
  const issueDoneAt = sql`greatest(${operationalIssues.resolvedAt}, ${operationalIssues.dismissedAt}, ${backOnRoadAt})`;

  const issuesFrom = sql`from ${operationalIssues}
    where ${operationalIssues.workspaceId} = ${auth.workspaceId}
      and ${operationalIssues.assetId} in ${inScope}`;
  const ordersFrom = sql`from ${workOrders}
    inner join ${commands} on ${commands.id} = ${workOrders.createdByCommandId}
    left join ${operationalIssues} on ${operationalIssues.workspaceId} = ${workOrders.workspaceId}
      and ${operationalIssues.id} = ${workOrders.issueId}
    where ${workOrders.workspaceId} = ${auth.workspaceId}
      and ${workOrders.assetId} in ${inScope}`;

  const result = await tx.execute<Entry>(sql`
    with entries as (
      select
        case when ${operationalIssues.takenByPrincipalId} is not null then 'TAKEN'
          when ${issueSentBackSql} then 'SENT_BACK' else 'NEW' end as section,
        ${operationalIssues.id} as issue_id,
        ${lastOrder(sql`'REJECTED', 'COMPLETED'`)} as work_order_id,
        false as release_blocked,
        (case when ${operationalIssues.takenByPrincipalId} is null or ${mine} then 0 else 2 end) + ${serious} as urgency,
        case when ${operationalIssues.takenByPrincipalId} is null
          then -${seconds(sql`greatest(${operationalIssues.reportedAt}, ${operationalIssues.sentBackAt})`)}
          else ${seconds(sql`${operationalIssues.reportedAt}`)} end as at
      ${issuesFrom} and ${issueUnplannedSql} and not ${issueAwaitsReleaseSql}
      union all
      select
        'TO_RELEASE', ${operationalIssues.id}, ${lastOrder(sql`'COMPLETED'`)}, ${blocked},
        case when ${blocked} then 1 else 0 end,
        ${seconds(sql`coalesce(
          (select max(o.completed_at) from ${workOrders} o
            where o.workspace_id = ${operationalIssues.workspaceId} and o.issue_id = ${operationalIssues.id}
              and o.status = 'COMPLETED' and ${completionStandsSql(sql`o.completed_at`)}),
          ${operationalIssues.resolvedAt}, ${operationalIssues.dismissedAt}, ${operationalIssues.reportedAt})`)}
      ${issuesFrom} and ${issueAwaitsReleaseSql} and not ${hasLiveOrder}
      union all
      select
        case when ${workOrders.status} <> 'APPROVED' then 'WAITING'
          when ${unclaimed} then 'SENT_BACK' else 'UNDER_WAY' end,
        ${workOrders.issueId}, ${workOrders.id}, false,
        case when ${workOrders.status} = 'APPROVED' and ${unclaimed} then ${serious}
          when ${workOrders.status} = 'APPROVED' and ${workOrders.completionRejectReason} is not null then -1
          when ${workOrders.status} <> 'APPROVED'
          or coalesce(${operationalIssues.takenByPrincipalId}, ${commands.tenantActorPrincipalId}) = ${auth.principalId}
          then 0 else 1 end,
        case when ${workOrders.status} = 'APPROVED' and ${unclaimed}
          then -${seconds(sql`${operationalIssues.sentBackAt}`)}
          else ${seconds(sql`coalesce(${workOrders.completedAt}, ${commands.executedAt})`)} end
      ${ordersFrom} and ${workOrders.status} in ('SUBMITTED', 'APPROVED', 'COMPLETION_SUBMITTED')
      union all
      select 'DONE', ${workOrders.issueId}, ${workOrders.id}, false, 0, -${seconds(repairDoneAt)}
      ${ordersFrom} and ${workOrders.status} = 'COMPLETED' and ${repairDoneAt} >= ${doneSince}
        and (${workOrders.issueId} is null or not ${issueAwaitsReleaseSql})
        and (${workOrders.issueId} is null or ${workOrders.id} = ${lastOrder(sql`'COMPLETED'`)})
        and (${workOrders.issueId} is null or ${operationalIssues.status} <> 'OPEN')
      union all
      select 'DONE', null, ${workOrders.id}, false, 0, -${seconds(sql`${workOrders.rejectedAt}`)}
      ${ordersFrom} and ${workOrders.status} = 'REJECTED' and ${workOrders.issueId} is null
        and ${workOrders.rejectedAt} >= ${doneSince}
      union all
      select 'DONE', ${operationalIssues.id}, null, false, 0, -${seconds(issueDoneAt)}
      ${issuesFrom} and ${operationalIssues.status} <> 'OPEN' and ${issueDoneAt} >= ${doneSince}
        and not ${issueAwaitsReleaseSql} and not ${hasLiveOrder}
        and ${lastOrder(sql`'COMPLETED'`)} is null
    ), ranked as (
      select *,
        count(*) over (partition by section)::int as total,
        row_number() over (partition by section order by urgency, at, coalesce(work_order_id, issue_id)) as position
      from entries
    )
    select section, issue_id, work_order_id, release_blocked, total
    from ranked where position <= ${SECTION_LIMIT}
    order by section, position
  `);
  return result.rows;
}

/** Who has to act on each waiting repair and each vehicle to put back, by entry. */
async function nextSteps(
  tx: TenantTx,
  auth: AuthContext,
  items: ReadonlyArray<{ section: MaintenanceInboxSectionCode; item: MaintenanceInboxItem }>,
  expectedCosts: ReadonlyMap<string, bigint | null>,
): Promise<Map<MaintenanceInboxItem, NextStep>> {
  const steps = new Map<MaintenanceInboxItem, NextStep>();
  const assign = (entries: readonly MaintenanceInboxItem[], found: readonly NextStep[]) =>
    entries.forEach((item, index) => steps.set(item, found[index]!));
  const waiting = (status: string) =>
    items.flatMap(({ section, item }) =>
      section === "WAITING" && item.workOrder?.status === status ? [{ item, order: item.workOrder }] : [],
    );
  const maker = (actor: { principalId: string | null } | null) =>
    actor?.principalId == null ? [] : [actor.principalId];

  const spending = waiting("SUBMITTED");
  assign(
    spending.map(({ item }) => item),
    await stepsFor(
      tx,
      auth,
      "DECIDE_WORK_ORDER",
      spending.map(({ order }) => ({
        branchId: order.branch.id,
        amountMinor: expectedCosts.get(order.id) ?? 0n,
        makerIds: maker(order.createdBy),
      })),
    ),
  );
  const closing = waiting("COMPLETION_SUBMITTED");
  assign(
    closing.map(({ item }) => item),
    await stepsFor(
      tx,
      auth,
      "DECIDE_WORK_ORDER_CLOSURE",
      closing.map(({ order }) => ({ branchId: order.branch.id, makerIds: maker(order.completedBy) })),
    ),
  );

  // Its taker let it go: whoever may do a repair can take it up.
  const abandoned = items.flatMap(({ section, item }) =>
    section === "UNDER_WAY" && item.workOrder && item.issue !== null && item.issue.takenBy === null
      ? [{ item, order: item.workOrder }]
      : [],
  );
  assign(
    abandoned.map(({ item }) => item),
    await stepsFor(tx, auth, "REPAIR", abandoned.map(({ order }) => ({ branchId: order.branch.id }))),
  );

  const releases = items.flatMap(({ section, item }) =>
    section === "TO_RELEASE" && !item.releaseBlocked && item.issue ? [{ item, issue: item.issue }] : [],
  );
  // Whoever vouched that a serious fault is gone may not also put the vehicle
  // back: every completer, or without a repair, whoever closed the problem.
  const serious = releases.map(({ issue }) => issue).filter((issue) => issue.safetyCritical);
  const completed = (issue: (typeof serious)[number]) =>
    issue.workOrders.filter((order) => order.status === "COMPLETED" && !order.sentBack).map((order) => order.id);
  const completers = await eventPrincipals(
    tx,
    auth.workspaceId,
    "work_order",
    serious.flatMap(completed),
    WORK_ORDER_COMPLETION_EVENTS,
  );
  const closers = await eventPrincipals(
    tx,
    auth.workspaceId,
    "operational_issue",
    serious.filter((issue) => completed(issue).length === 0).map((issue) => issue.id),
    ISSUE_CLOSURE_EVENTS,
  );
  assign(
    releases.map(({ item }) => item),
    await stepsFor(
      tx,
      auth,
      "RELEASE",
      releases.map(({ issue }) => ({
        branchId: issue.branch.id,
        makerIds: [
          ...completed(issue).flatMap((id) => [...(completers.get(id) ?? [])]),
          ...(closers.get(issue.id) ?? []),
        ],
      })),
    ),
  );
  return steps;
}

/** `GET /v1/maintenance/inbox`: every problem and repair somebody still acts on, in one request (#885). */
export function registerMaintenanceInboxReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/maintenance/inbox", module: "MAINTENANCE", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, auth, modules, read }): Promise<MaintenanceInbox> => {
      const query = maintenanceInboxQuery.safeParse(req.query);
      if (!query.success) throw invalidRequest();

      return read(async (tx) => {
        const entries = await findEntries(tx, auth, query.data.branchId);
        const issueIds = entries.flatMap((entry) => entry.issue_id ?? []);
        const orderIds = entries.flatMap((entry) => entry.work_order_id ?? []);
        const issueRows =
          issueIds.length === 0
            ? []
            : await selectIssues(tx).where(
                and(eq(operationalIssues.workspaceId, auth.workspaceId), inArray(operationalIssues.id, issueIds)),
              );
        const orderRows =
          orderIds.length === 0
            ? []
            : await selectWorkOrders(tx).where(
                and(eq(workOrders.workspaceId, auth.workspaceId), inArray(workOrders.id, orderIds)),
              );
        const issues = new Map(
          (await issueItems(tx, auth.workspaceId, issueRows)).map((issue) => [issue.id, issue]),
        );
        const orders = new Map(
          (await workOrderItems(tx, auth, modules, orderRows)).map((order) => [order.id, order]),
        );

        const items = entries.map((entry) => ({
          section: entry.section,
          item: {
            issue: issues.get(entry.issue_id ?? "") ?? null,
            workOrder: orders.get(entry.work_order_id ?? "") ?? null,
            next: null,
            releaseBlocked: entry.release_blocked,
          } satisfies MaintenanceInboxItem as MaintenanceInboxItem,
        }));
        // The row's own amount, not the serialized one, which is null for a reader who may not see it.
        const steps = await nextSteps(
          tx,
          auth,
          items,
          new Map(orderRows.map((row) => [row.id, row.expectedCostMinor])),
        );

        return {
          doneWindowDays: DONE_WINDOW_DAYS,
          sections: MAINTENANCE_INBOX_SECTIONS.map((code) => ({
            code,
            total: entries.find((entry) => entry.section === code)?.total ?? 0,
            items: items
              .filter(({ section }) => section === code)
              .map(({ item }) => ({ ...item, next: steps.get(item) ?? null })),
          })),
        };
      });
    },
  );
}
