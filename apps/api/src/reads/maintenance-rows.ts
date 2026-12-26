import type { HistoryActor, IssueListItem, ModuleCode, WorkOrderListItem } from "@routiq/contracts";
import { and, asc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AuthContext } from "../auth/types.js";
import {
  completionStands,
  completionStandsSql,
  ISSUE_CLOSURE_EVENTS,
  WORK_ORDER_COMPLETION_EVENTS,
} from "../commands/work-order-lookup.js";
import {
  assetAvailabilityIntervals,
  assets,
  branches,
  commands,
  operationalIssues,
  principals,
  workOrders,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { commandActors, lastEventActors, lastEvents, toActor } from "./actors.js";
import { likePattern } from "./assets.js";
import { microsecondKey } from "./cursor.js";
import { commandArtifacts } from "./record-artifacts.js";
import { serializeMinor } from "./serialize-minor.js";
import {
  costToCome,
  parseActualCost,
  workOrderActualCostSql,
  workOrderCostToComeColumns,
  workOrderMoneyVisibility,
} from "./work-order-cost.js";

/**
 * The problem and the repair as every maintenance read shows them: the two
 * lists, the two records and the inbox select the same columns here, so a row
 * and the record it opens cannot disagree.
 */

const takers = alias(principals, "takers");

/** Neither a problem nor a repair has a branch of its own: both follow their vehicle. */
export function vehicleScope(auth: AuthContext, branchId?: string): SQL[] {
  return [
    ...(auth.branchScope === "ALL" ? [] : [inArray(assets.branchId, auth.branchScope)]),
    ...(branchId === undefined ? [] : [eq(assets.branchId, branchId)]),
  ];
}

/** "OT-0003", "PB-3" and "3" all name record 3. */
const RECORD_NUMBER = /^(?:(?:OT|WO|PB)-?)?0*([1-9]\d{0,8})$/i;

/** The vehicle, the words typed about it, or the record's own number. */
export function maintenanceSearchSql(
  search: string,
  record: typeof workOrders | typeof operationalIssues,
): SQL | undefined {
  const pattern = likePattern(search);
  const number = RECORD_NUMBER.exec(search)?.[1];
  return or(
    ilike(assets.assetCode, pattern),
    ilike(assets.registrationNumber, pattern),
    ilike(record.description, pattern),
    ...(number === undefined ? [] : [eq(record.number, Number(number))]),
  );
}

const person = (principalId: string, displayName: string | null): HistoryActor => ({
  principalId,
  displayName,
  scope: "WORKSPACE",
});

function serializeOptionalMinor(value: bigint | null): number | null {
  return value === null ? null : serializeMinor(value);
}

interface OffRoad {
  since: string;
  until: string | null;
}

/** How long each problem kept its vehicle off the road; one that never stopped it is absent. */
async function offRoadByIssue(
  tx: TenantTx,
  workspaceId: string,
  issueIds: readonly string[],
): Promise<Map<string, OffRoad>> {
  if (issueIds.length === 0) return new Map();
  const rows = await tx
    .select({
      issueId: assetAvailabilityIntervals.openedByIssueId,
      openedAt: assetAvailabilityIntervals.openedAt,
      closedAt: assetAvailabilityIntervals.closedAt,
    })
    .from(assetAvailabilityIntervals)
    .where(
      and(
        eq(assetAvailabilityIntervals.workspaceId, workspaceId),
        inArray(assetAvailabilityIntervals.openedByIssueId, [...issueIds]),
      ),
    )
    // A map keeps the last one written: the latest stop.
    .orderBy(asc(assetAvailabilityIntervals.openedAt));
  return new Map(
    rows.map((row) => [
      row.issueId,
      { since: row.openedAt.toISOString(), until: row.closedAt?.toISOString() ?? null },
    ]),
  );
}

/** The problem's last repair was sent back, and nobody has said since that it is done. */
export const issueSentBackSql: SQL<boolean> = sql<boolean>`(${operationalIssues.status} = 'OPEN'
  and ${operationalIssues.sentBackAt} is not null
  and not exists (
    select 1 from ${workOrders} answer
    where answer.workspace_id = ${operationalIssues.workspaceId}
      and answer.issue_id = ${operationalIssues.id}
      and answer.status in ('COMPLETION_SUBMITTED', 'COMPLETED')
      and answer.completed_at > ${operationalIssues.sentBackAt}
  ))`;

export function selectIssues(tx: TenantTx) {
  return tx
    .select({
      id: operationalIssues.id,
      number: operationalIssues.number,
      assetId: operationalIssues.assetId,
      assetCode: assets.assetCode,
      registrationNumber: assets.registrationNumber,
      branchId: assets.branchId,
      branchCode: branches.code,
      branchName: branches.name,
      description: operationalIssues.description,
      safetyCritical: operationalIssues.safetyCritical,
      category: operationalIssues.category,
      reportedAt: operationalIssues.reportedAt,
      reportedAtKey: microsecondKey(operationalIssues.reportedAt),
      status: operationalIssues.status,
      resolvedAt: operationalIssues.resolvedAt,
      resolutionNote: operationalIssues.resolutionNote,
      dismissedAt: operationalIssues.dismissedAt,
      dismissReason: operationalIssues.dismissReason,
      takenByPrincipalId: operationalIssues.takenByPrincipalId,
      takenByName: takers.displayName,
      takenAt: operationalIssues.takenAt,
      sentBackAt: operationalIssues.sentBackAt,
      sentBackReason: operationalIssues.sentBackReason,
      sentBackWorkOrderId: operationalIssues.sentBackWorkOrderId,
      sentBackByCommandId: operationalIssues.sentBackByCommandId,
      sentBackOpen: issueSentBackSql,
      rowVersion: operationalIssues.rowVersion,
      createdByCommandId: operationalIssues.createdByCommandId,
      reporter: {
        principalId: commands.tenantActorPrincipalId,
        displayName: principals.displayName,
        scope: commands.scope,
      },
    })
    .from(operationalIssues)
    .innerJoin(
      assets,
      and(eq(assets.workspaceId, operationalIssues.workspaceId), eq(assets.id, operationalIssues.assetId)),
    )
    .innerJoin(branches, and(eq(branches.workspaceId, assets.workspaceId), eq(branches.id, assets.branchId)))
    .innerJoin(
      commands,
      and(
        eq(commands.workspaceId, operationalIssues.workspaceId),
        eq(commands.id, operationalIssues.createdByCommandId),
      ),
    )
    .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
    .leftJoin(takers, eq(takers.id, operationalIssues.takenByPrincipalId))
    .$dynamic();
}

export type IssueRecordRow = Awaited<ReturnType<typeof selectIssues>>[number];

/** Statuses in which a completion stands, so its declarer is a live maker. */
const COMPLETION_DECLARED = new Set(["COMPLETION_SUBMITTED", "COMPLETED"]);

export async function issueItems(
  tx: TenantTx,
  workspaceId: string,
  rows: readonly IssueRecordRow[],
): Promise<IssueListItem[]> {
  if (rows.length === 0) return [];
  const issueIds = rows.map((row) => row.id);

  // A transaction owns one pg connection, so the lookups run one after another.
  const repairs = await tx
    .select({
      id: workOrders.id,
      number: workOrders.number,
      issueId: workOrders.issueId,
      status: workOrders.status,
      completedAt: workOrders.completedAt,
    })
    .from(workOrders)
    .where(and(eq(workOrders.workspaceId, workspaceId), inArray(workOrders.issueId, issueIds)))
    .orderBy(asc(workOrders.number));
  const stopped = await tx
    .select({ assetId: assetAvailabilityIntervals.assetId })
    .from(assetAvailabilityIntervals)
    .where(
      and(
        eq(assetAvailabilityIntervals.workspaceId, workspaceId),
        inArray(assetAvailabilityIntervals.assetId, [...new Set(rows.map((row) => row.assetId))]),
        isNull(assetAvailabilityIntervals.closedAt),
      ),
    );
  const stoppedAssetIds = new Set(stopped.map((row) => row.assetId));
  const offRoad = await offRoadByIssue(tx, workspaceId, issueIds);
  const closers = await lastEventActors(
    tx,
    workspaceId,
    "operational_issue",
    rows.filter((row) => row.status !== "OPEN").map((row) => row.id),
    ISSUE_CLOSURE_EVENTS,
  );
  const finishers = await lastEventActors(
    tx,
    workspaceId,
    "work_order",
    repairs.filter((repair) => COMPLETION_DECLARED.has(repair.status)).map((repair) => repair.id),
    WORK_ORDER_COMPLETION_EVENTS,
  );
  const sendBacks = rows.flatMap((row) => row.sentBackByCommandId ?? []);
  const senders = await commandActors(tx, workspaceId, sendBacks);
  const photos = await commandArtifacts(tx, workspaceId, sendBacks);
  const sentBack = (row: IssueRecordRow): IssueListItem["sentBack"] =>
    row.sentBackByCommandId === null
      ? null
      : {
          reason: row.sentBackReason!,
          by: senders.get(row.sentBackByCommandId)!,
          at: row.sentBackAt!.toISOString(),
          artifacts: photos.get(row.sentBackByCommandId) ?? [],
          open: row.sentBackOpen,
          workOrderId: row.sentBackWorkOrderId!,
        };

  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    asset: { id: row.assetId, assetCode: row.assetCode, registrationNumber: row.registrationNumber },
    branch: { id: row.branchId, code: row.branchCode, name: row.branchName },
    description: row.description,
    safetyCritical: row.safetyCritical,
    category: row.category,
    reportedAt: row.reportedAt.toISOString(),
    reportedBy: toActor(row.reporter),
    takenBy: row.takenByPrincipalId === null ? null : person(row.takenByPrincipalId, row.takenByName),
    takenAt: row.takenAt?.toISOString() ?? null,
    offRoad: offRoad.get(row.id) ?? null,
    status: row.status,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolutionNote: row.resolutionNote,
    dismissedAt: row.dismissedAt?.toISOString() ?? null,
    dismissReason: row.dismissReason,
    closedBy: closers.get(row.id) ?? null,
    sentBack: sentBack(row),
    workOrders: repairs
      .filter((repair) => repair.issueId === row.id)
      .map((repair) => ({
        id: repair.id,
        number: repair.number,
        status: repair.status,
        sentBack: repair.status === "COMPLETED" && !completionStands(repair, row),
        completedBy: finishers.get(repair.id) ?? null,
      })),
    assetUnavailable: stoppedAssetIds.has(row.assetId),
    rowVersion: row.rowVersion,
  }));
}

export function selectWorkOrders(tx: TenantTx) {
  return tx
    .select({
      id: workOrders.id,
      number: workOrders.number,
      status: workOrders.status,
      description: workOrders.description,
      assetId: workOrders.assetId,
      assetCode: assets.assetCode,
      registrationNumber: assets.registrationNumber,
      branchId: assets.branchId,
      branchCode: branches.code,
      branchName: branches.name,
      expectedCostMinor: workOrders.expectedCostMinor,
      actualCostMinor: workOrderActualCostSql(),
      declaredCostMinor: workOrders.declaredCostMinor,
      costOutcome: workOrders.costOutcome,
      ...workOrderCostToComeColumns(),
      currency: workOrders.currency,
      issueId: workOrders.issueId,
      issueNumber: operationalIssues.number,
      safetyCritical: operationalIssues.safetyCritical,
      issueSentBackAt: operationalIssues.sentBackAt,
      issueSentBackOpen: issueSentBackSql,
      takenByPrincipalId: operationalIssues.takenByPrincipalId,
      takenByName: takers.displayName,
      summary: workOrders.summary,
      cancelReason: workOrders.cancelReason,
      rejectReason: workOrders.rejectReason,
      completionRejectReason: workOrders.completionRejectReason,
      resolveLinkedIssue: workOrders.resolveLinkedIssue,
      // A repair has no timestamp of its own: the receipt that wrote it has one.
      createdAt: commands.executedAt,
      createdAtKey: microsecondKey(commands.executedAt),
      createdByCommandId: workOrders.createdByCommandId,
      completedAt: workOrders.completedAt,
      cancelledAt: workOrders.cancelledAt,
      rejectedAt: workOrders.rejectedAt,
      rowVersion: workOrders.rowVersion,
      creator: {
        principalId: commands.tenantActorPrincipalId,
        displayName: principals.displayName,
        scope: commands.scope,
      },
    })
    .from(workOrders)
    .innerJoin(assets, and(eq(assets.workspaceId, workOrders.workspaceId), eq(assets.id, workOrders.assetId)))
    .innerJoin(branches, and(eq(branches.workspaceId, assets.workspaceId), eq(branches.id, assets.branchId)))
    .innerJoin(
      commands,
      and(eq(commands.workspaceId, workOrders.workspaceId), eq(commands.id, workOrders.createdByCommandId)),
    )
    .leftJoin(
      operationalIssues,
      and(
        eq(operationalIssues.workspaceId, workOrders.workspaceId),
        eq(operationalIssues.id, workOrders.issueId),
      ),
    )
    .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
    .leftJoin(takers, eq(takers.id, operationalIssues.takenByPrincipalId))
    .$dynamic();
}

export type WorkOrderRecordRow = Awaited<ReturnType<typeof selectWorkOrders>>[number];

export async function workOrderItems(
  tx: TenantTx,
  auth: AuthContext,
  modules: ReadonlySet<ModuleCode>,
  rows: readonly WorkOrderRecordRow[],
): Promise<WorkOrderListItem[]> {
  if (rows.length === 0) return [];
  const { workspaceId } = auth;
  const idsWhere = (keep: (row: WorkOrderRecordRow) => boolean) => rows.filter(keep).map((row) => row.id);

  // A completion sent back returns the order to APPROVED, and its old declarer
  // is nobody's maker until the work is declared again.
  const completers = await lastEventActors(
    tx,
    workspaceId,
    "work_order",
    idsWhere((row) => COMPLETION_DECLARED.has(row.status)),
    WORK_ORDER_COMPLETION_EVENTS,
  );
  // Who refused the spend, or sent the finished work back, and when (#746).
  const refusers = await lastEventActors(
    tx,
    workspaceId,
    "work_order",
    idsWhere((row) => row.status === "REJECTED"),
    ["work_order.rejected"],
  );
  const sendBacks = await lastEvents(
    tx,
    workspaceId,
    "work_order",
    idsWhere((row) => row.completionRejectReason !== null),
    ["work_order.completion_rejected"],
  );
  const photos = await commandArtifacts(
    tx,
    workspaceId,
    [...sendBacks.values()].map((event) => event.commandId),
  );
  const sentBack = (row: WorkOrderRecordRow): WorkOrderListItem["sentBack"] => {
    const event = sendBacks.get(row.id);
    if (row.completionRejectReason === null || event === undefined) return null;
    const failed =
      row.status === "COMPLETED" && !completionStands(row, { sentBackAt: row.issueSentBackAt });
    return {
      reason: row.completionRejectReason,
      by: event.actor,
      at: event.occurredAt.toISOString(),
      artifacts: photos.get(event.commandId) ?? [],
      open: row.status === "APPROVED" || (failed && row.issueSentBackOpen),
    };
  };
  const offRoad = await offRoadByIssue(
    tx,
    workspaceId,
    rows.flatMap((row) => (row.issueId === null ? [] : [row.issueId])),
  );
  const visible = workOrderMoneyVisibility(auth, modules);

  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    status: row.status,
    description: row.description,
    asset: { id: row.assetId, assetCode: row.assetCode, registrationNumber: row.registrationNumber },
    branch: { id: row.branchId, code: row.branchCode, name: row.branchName },
    // Null, never zero: a hidden figure must not read as a free repair (#82).
    expectedCostMinor: visible.estimate ? serializeOptionalMinor(row.expectedCostMinor) : null,
    ...(visible.actual
      ? {
          actualCostMinor: serializeOptionalMinor(parseActualCost(row.actualCostMinor)),
          declaredCostMinor: serializeOptionalMinor(row.declaredCostMinor),
          costToCome: costToCome(row),
        }
      : { actualCostMinor: null, declaredCostMinor: null, costToCome: null }),
    costOutcome: row.costOutcome,
    currency: row.currency,
    issue:
      row.issueId === null
        ? null
        : {
            id: row.issueId,
            number: row.issueNumber,
            safetyCritical: row.safetyCritical ?? false,
            offRoad: offRoad.get(row.issueId) ?? null,
            taken: row.takenByPrincipalId !== null,
          },
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    rejectedAt: row.rejectedAt?.toISOString() ?? null,
    rejectReason: row.rejectReason,
    rejectedBy: refusers.get(row.id) ?? null,
    completionRejectReason: row.completionRejectReason,
    sentBack: sentBack(row),
    takenBy:
      row.takenByPrincipalId === null
        ? toActor(row.creator)
        : person(row.takenByPrincipalId, row.takenByName),
    rowVersion: row.rowVersion,
    createdBy: toActor(row.creator),
    completedBy: completers.get(row.id) ?? null,
  }));
}

/** The problem's vehicle is off the road because of it, and nothing is left to repair. */
export const issueAwaitsReleaseSql: SQL<boolean> = sql<boolean>`(exists (
  select 1 from ${assetAvailabilityIntervals}
  where ${assetAvailabilityIntervals.workspaceId} = ${operationalIssues.workspaceId}
    and ${assetAvailabilityIntervals.openedByIssueId} = ${operationalIssues.id}
    and ${assetAvailabilityIntervals.closedAt} is null
) and (${operationalIssues.status} <> 'OPEN' or exists (
  select 1 from ${workOrders}
  where ${workOrders.workspaceId} = ${operationalIssues.workspaceId}
    and ${workOrders.issueId} = ${operationalIssues.id}
    and ${workOrders.status} = 'COMPLETED'
    and ${completionStandsSql(workOrders.completedAt)}
)))`;
