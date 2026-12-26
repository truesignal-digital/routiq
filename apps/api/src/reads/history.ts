import {
  canReadDocuments,
  moneyReadScope,
  readsOwnTripsOnly,
  HISTORY_ENTITY_MODULE,
  historyEntityType,
  historyEventDiff,
  historyListQuery,
  historyListResponse,
  type HistoryEntityType,
  type Role,
} from "@routiq/contracts";
import { and, arrayContained, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import {
  activities,
  activityAssetSegments,
  assetAvailabilityIntervals,
  assets,
  auditEvents,
  documents,
  financialEntries,
  meterReadings,
  movementLegs,
  memberships,
  notes,
  operationalIssues,
  payments,
  persons,
  stockLocations,
  stockMovements,
  vehicleWarranties,
  workOrders,
  workspaces,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { presentChanges } from "./history-present.js";
import { diffCurrency, diffStates, showsHistoryMoney } from "./history-state.js";
import { historySort, peopleIn, readLines, type HistoryContext, type HistoryScope } from "./history-lines.js";
import { STOCK_READER_ROLES } from "./inventory-items.js";
import { isModuleEnabled } from "../modules/registry.js";
import { canReadEntry, readableEntrySql } from "./money-scope.js";
import { SUPPLIER_READER_ROLES } from "./suppliers.js";
import { canReadTrip } from "./trip-scope.js";
import { decodeTimestampCursor } from "./cursor.js";
import { ADMINISTRATORS, ANY_ROLE, defineRead } from "./define-read.js";
import { workspaceTimezone } from "./workspace-day.js";

/**
 * The branch a record belongs to, for the types that have one — their own, or
 * their parent's. Undefined when the record does not exist.
 */
type BranchOf = (tx: TenantTx, workspaceId: string, entityId: string) => Promise<string | undefined>;

async function first(rows: Promise<Array<{ branchId: string }>>): Promise<string | undefined> {
  return (await rows)[0]?.branchId;
}

const byAsset: BranchOf = (tx, workspaceId, assetId) =>
  first(
    tx
      .select({ branchId: assets.branchId })
      .from(assets)
      .where(and(eq(assets.workspaceId, workspaceId), eq(assets.id, assetId)))
      .limit(1),
  );

const byActivity: BranchOf = (tx, workspaceId, entityId) =>
  first(
    tx
      .select({ branchId: activities.branchId })
      .from(activities)
      .where(and(eq(activities.workspaceId, workspaceId), eq(activities.id, entityId)))
      .limit(1),
  );

/** A child row whose branch is its activity's. */
function viaActivity(
  table: typeof activityAssetSegments | typeof movementLegs,
): BranchOf {
  return (tx, workspaceId, entityId) =>
    first(
      tx
        .select({ branchId: activities.branchId })
        .from(table)
        .innerJoin(
          activities,
          and(eq(activities.workspaceId, table.workspaceId), eq(activities.id, table.activityId)),
        )
        .where(and(eq(table.workspaceId, workspaceId), eq(table.id, entityId)))
        .limit(1),
    );
}

/** A maintenance, document or note row whose branch is its asset's. */
function viaAsset(
  table:
    | typeof documents
    | typeof workOrders
    | typeof operationalIssues
    | typeof assetAvailabilityIntervals
    | typeof notes
    | typeof vehicleWarranties,
): BranchOf {
  return (tx, workspaceId, entityId) =>
    first(
      tx
        .select({ branchId: assets.branchId })
        .from(table)
        .innerJoin(
          assets,
          and(eq(assets.workspaceId, table.workspaceId), eq(assets.id, table.assetId)),
        )
        .where(and(eq(table.workspaceId, workspaceId), eq(table.id, entityId)))
        .limit(1),
    );
}

/**
 * A reading taken during a job belongs to the job's branch — where it was
 * recorded and who may see the job; a standalone reading to its asset's.
 */
const byMeterReading: BranchOf = async (tx, workspaceId, entityId) => {
  const [reading] = await tx
    .select({ assetId: meterReadings.assetId, activityId: meterReadings.activityId })
    .from(meterReadings)
    .where(and(eq(meterReadings.workspaceId, workspaceId), eq(meterReadings.id, entityId)))
    .limit(1);
  if (!reading) return undefined;
  return reading.activityId === null
    ? byAsset(tx, workspaceId, reading.assetId)
    : byActivity(tx, workspaceId, reading.activityId);
};

const byPerson: BranchOf = (tx, workspaceId, entityId) =>
  first(
    tx
      .select({ branchId: persons.branchId })
      .from(persons)
      .where(and(eq(persons.workspaceId, workspaceId), eq(persons.id, entityId)))
      .limit(1),
  );

const byFinancialEntry: BranchOf = (tx, workspaceId, entityId) =>
  first(
    tx
      .select({ branchId: financialEntries.branchId })
      .from(financialEntries)
      .where(and(eq(financialEntries.workspaceId, workspaceId), eq(financialEntries.id, entityId)))
      .limit(1),
  );

const byPayment: BranchOf = (tx, workspaceId, entityId) =>
  first(
    tx
      .select({ branchId: payments.branchId })
      .from(payments)
      .where(and(eq(payments.workspaceId, workspaceId), eq(payments.id, entityId)))
      .limit(1),
  );

/** A movement's branch is its store's. */
const byStockMovement: BranchOf = (tx, workspaceId, entityId) =>
  first(
    tx
      .select({ branchId: stockLocations.branchId })
      .from(stockMovements)
      .innerJoin(
        stockLocations,
        and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
      )
      .where(and(eq(stockMovements.workspaceId, workspaceId), eq(stockMovements.id, entityId)))
      .limit(1),
  );

/**
 * Branch scope per history entity type (#58), explicit for every type so a new
 * one cannot fall through to "allow": the Record's key set is the closed
 * entity vocabulary, and `WORKSPACE` must be chosen on purpose. Workspace-level
 * types have no branch; the module gate and RLS are their whole rule.
 */
const HISTORY_BRANCH_SCOPE: Record<HistoryEntityType, BranchOf | "WORKSPACE"> = {
  activity: byActivity,
  activity_asset_segment: viaActivity(activityAssetSegments),
  approval_rule: "WORKSPACE",
  asset: byAsset,
  asset_availability_interval: viaAsset(assetAvailabilityIntervals),
  category: "WORKSPACE",
  document: viaAsset(documents),
  financial_entry: byFinancialEntry,
  /** Its own rule, `canReadMember`: a person may work in several branches. */
  membership: "WORKSPACE",
  meter_reading: byMeterReading,
  movement_leg: viaActivity(movementLegs),
  note: viaAsset(notes),
  operational_issue: viaAsset(operationalIssues),
  payment: byPayment,
  person: byPerson,
  posting_period: "WORKSPACE",
  stock_movement: byStockMovement,
  /** A garage serves every branch, as in the supplier list. */
  supplier: "WORKSPACE",
  vehicle_warranty: viaAsset(vehicleWarranties),
  work_order: viaAsset(workOrders),
  workspace: "WORKSPACE",
  workspace_module: "WORKSPACE",
  workspace_template: "WORKSPACE",
};

/** The record types only some roles read, by the rule of the read that lists them. */
const HISTORY_READERS: Partial<Record<HistoryEntityType, readonly Role[]>> = {
  membership: ADMINISTRATORS,
  /** Its changes carry the phone, which the people list keeps to the same roles. */
  person: ADMINISTRATORS,
  stock_movement: STOCK_READER_ROLES,
  supplier: SUPPLIER_READER_ROLES,
};

/**
 * Whether the member list shows this person: an administrator of some branches
 * reaches only those whose every branch is one of theirs.
 */
async function canReadMember(tx: TenantTx, auth: AuthContext, principalId: string): Promise<boolean> {
  if (auth.branchScope === "ALL") return true;
  const [member] = await tx
    .select({ principalId: memberships.principalId })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, auth.workspaceId),
        eq(memberships.principalId, principalId),
        eq(memberships.allBranches, false),
        arrayContained(memberships.branchIds, auth.branchScope),
      ),
    )
    .limit(1);
  return member !== undefined;
}

/**
 * Whether the actor may read this record's history. Outside their branches the
 * answer is the same 404 the record's detail read gives — the timeline is not a
 * side door to data the detail withholds. Checked against the branch the record
 * belongs to NOW (an asset transferred away takes its history with it).
 *
 * An entry's snapshots carry its amounts, so its timeline follows the
 * caller's money scope (`readableEntrySql`): a driver's own entries, the
 * workshop's work-order costs; any other entry is the same 404. A document's
 * timeline is for the roles that read documents. A trip's timeline, and its
 * legs' and segments', follows the trip scope: a driver's own trips only.
 */
export async function canReadHistory(
  tx: TenantTx,
  auth: AuthContext,
  entityType: HistoryEntityType,
  entityId: string,
): Promise<boolean> {
  const readers = HISTORY_READERS[entityType];
  if (readers !== undefined && !readers.includes(auth.role)) return false;
  if (entityType === "membership") return canReadMember(tx, auth, entityId);
  const scope = HISTORY_BRANCH_SCOPE[entityType];
  if (scope !== "WORKSPACE" && auth.branchScope !== "ALL") {
    const branchId = await scope(tx, auth.workspaceId, entityId);
    if (branchId === undefined || !auth.branchScope.includes(branchId)) return false;
  }
  if (entityType === "financial_entry") {
    // The branch check above is the whole rule for the ledger and the counter.
    const scope = moneyReadScope(auth.role);
    if (scope === "OWN_ENTRIES" || scope === "WORK_ORDER_COSTS") {
      return canReadEntry(tx, auth, entityId);
    }
  }
  // Whoever may read an expense may read what was paid for it, and nobody else (ADR-0019).
  if (entityType === "payment") return canReadPayment(tx, auth, entityId);
  // A warranty carries its papers, so it follows the same roles.
  if (entityType === "document" || entityType === "vehicle_warranty") return canReadDocuments(auth.role);
  const tripOf = HISTORY_TRIP_OF[entityType];
  if (tripOf !== undefined && readsOwnTripsOnly(auth.role)) {
    // A driver's own trips only (#545), by the rule the trip reads apply.
    const tripId = await tripOf(tx, auth.workspaceId, entityId);
    return tripId !== undefined && (await canReadTrip(tx, auth, tripId));
  }
  return true;
}

async function canReadPayment(tx: TenantTx, auth: AuthContext, paymentId: string): Promise<boolean> {
  const [entry] = await tx
    .select({ id: financialEntries.id })
    .from(payments)
    .innerJoin(
      financialEntries,
      and(
        eq(financialEntries.workspaceId, payments.workspaceId),
        eq(financialEntries.settlementId, payments.settlementId),
      ),
    )
    .where(and(eq(payments.id, paymentId), readableEntrySql(auth)))
    .limit(1);
  return entry !== undefined;
}

/** The trip a trip-scoped record belongs to: itself, or its parent. */
type TripOf = (tx: TenantTx, workspaceId: string, entityId: string) => Promise<string | undefined>;

function childTrip(table: typeof activityAssetSegments | typeof movementLegs): TripOf {
  return async (tx, workspaceId, entityId) =>
    (
      await tx
        .select({ activityId: table.activityId })
        .from(table)
        .where(and(eq(table.workspaceId, workspaceId), eq(table.id, entityId)))
        .limit(1)
    )[0]?.activityId;
}

/** The entity types whose history is a trip's: they follow the trip scope. */
const HISTORY_TRIP_OF: Partial<Record<HistoryEntityType, TripOf>> = {
  activity: async (_tx, _workspaceId, entityId) => entityId,
  activity_asset_segment: childTrip(activityAssetSegments),
  movement_leg: childTrip(movementLegs),
};

/**
 * The story a repair, a problem or a trip is told in, and the records it is
 * made of. Undefined for a record that stands alone: its own events are all of
 * its history.
 */
async function storyOf(
  tx: TenantTx,
  workspaceId: string,
  entityType: HistoryEntityType,
  entityId: string,
): Promise<{ scope: HistoryScope; story: string } | undefined> {
  if (entityType === "activity") {
    return { scope: { of: "trip", tripId: entityId }, story: `activity:${entityId}` };
  }
  if (entityType === "operational_issue") {
    const [issue] = await tx
      .select({ assetId: operationalIssues.assetId })
      .from(operationalIssues)
      .where(and(eq(operationalIssues.workspaceId, workspaceId), eq(operationalIssues.id, entityId)))
      .limit(1);
    return issue && { scope: { of: "vehicle", assetId: issue.assetId }, story: `operational_issue:${entityId}` };
  }
  if (entityType === "work_order") {
    const [order] = await tx
      .select({ assetId: workOrders.assetId, issueId: workOrders.issueId })
      .from(workOrders)
      .where(and(eq(workOrders.workspaceId, workspaceId), eq(workOrders.id, entityId)))
      .limit(1);
    return (
      order && {
        scope: { of: "vehicle", assetId: order.assetId },
        story: order.issueId === null ? `work_order:${entityId}` : `operational_issue:${order.issueId}`,
      }
    );
  }
  return undefined;
}

export function registerHistoryReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  /**
   * History is visible to whoever can read the record: the gate is the owning
   * module's entitlement plus RLS and the record's branch scope, with the
   * per-role rules on top — money scope and documents (`canReadHistory`). Field staff
   * seeing "the office corrected my sheet" is the point, not a leak.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/history/:entityType/:entityId", module: "CORE", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, reply, auth, modules, read }) => {
      try {
        const parsedParams = z
          .object({ entityType: historyEntityType, entityId: z.uuid() })
          .safeParse(req.params);
        if (!parsedParams.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { entityType, entityId } = parsedParams.data;

        const parsedQuery = historyListQuery.safeParse(req.query);
        if (!parsedQuery.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { cursor, limit, story, person, from, to } = parsedQuery.data;

        const moduleCode = HISTORY_ENTITY_MODULE[entityType];

        const result = await read(async (tx) => {
          if (!(await isModuleEnabled(tx, auth.workspaceId, moduleCode))) {
            return { error: "MODULE_DISABLED" as const };
          }
          if (!(await canReadHistory(tx, auth, entityType, entityId))) {
            return { error: "REFERENCE_NOT_FOUND" as const };
          }

          const position = cursor ? decodeTimestampCursor(cursor, historySort) : undefined;
          if (cursor && !position) return { error: "VALIDATION_FAILED" as const };

          const whole = story ? await storyOf(tx, auth.workspaceId, entityType, entityId) : undefined;
          const context: HistoryContext = {
            auth,
            modules,
            scope: whole?.scope ?? { of: "record", entityType, entityId },
            told: whole !== undefined,
            timezone: await workspaceTimezone(tx, auth.workspaceId),
          };
          const { lines, nextCursor } = await readLines(tx, context, {
            story: whole?.story,
            filter: { person, from, to },
            cursor: position,
            limit,
          });
          // The choices of the filter do not change from page to page.
          const people = position === undefined ? await peopleIn(tx, context, whole?.story) : [];
          return { items: lines, nextCursor, people };
        });

        if ("error" in result) {
          if (result.error === "REFERENCE_NOT_FOUND") {
            return reply.status(404).send({ error: { code: result.error } });
          }
          return result.error === "MODULE_DISABLED"
            ? reply.status(403).send({
                error: { code: "MODULE_DISABLED", metadata: { module: moduleCode } },
              })
            : reply.status(400).send({ error: { code: result.error } });
        }
        return historyListResponse.parse(result);
      } catch (error) {
        req.log.error({ err: error }, "record history read failed");
        return reply.status(500).send({ error: { code: "READ_FAILED" } });
      }
    },
  );

  /**
   * What one event changed. Same gate as the timeline it hangs off — owning
   * module, RLS, branch scope and the money scope — and the same rule about the snapshots: they are projected
   * through `HISTORY_STATE_KEYS` here and never served raw.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/history/:entityType/:entityId/:eventId", module: "CORE", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, reply, auth, modules, read }) => {
      try {
        const parsedParams = z
          .object({
            entityType: historyEntityType,
            entityId: z.uuid(),
            eventId: z.uuid(),
          })
          .safeParse(req.params);
        if (!parsedParams.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { entityType, entityId, eventId } = parsedParams.data;

        const moduleCode = HISTORY_ENTITY_MODULE[entityType];

        const result = await read(async (tx) => {
          if (!(await isModuleEnabled(tx, auth.workspaceId, moduleCode))) {
            return { error: "MODULE_DISABLED" as const };
          }
          if (!(await canReadHistory(tx, auth, entityType, entityId))) {
            return { error: "REFERENCE_NOT_FOUND" as const };
          }

          const [row] = await tx
            .select({
              eventId: auditEvents.id,
              beforeState: auditEvents.beforeState,
              afterState: auditEvents.afterState,
              workspaceCurrency: workspaces.defaultCurrency,
            })
            .from(auditEvents)
            .innerJoin(
              workspaces,
              eq(workspaces.id, auditEvents.workspaceId),
            )
            .where(
              and(
                eq(auditEvents.workspaceId, auth.workspaceId),
                eq(auditEvents.entityType, entityType),
                eq(auditEvents.entityId, entityId),
                eq(auditEvents.id, eventId),
              ),
            )
            .limit(1);
          if (!row) return { row };

          const changes = await presentChanges(
            tx,
            auth.workspaceId,
            entityType,
            diffStates(entityType, row.beforeState, row.afterState),
            { showMoney: showsHistoryMoney(entityType, auth, modules) },
          );
          return { row, changes };
        });

        if ("error" in result) {
          if (result.error === "REFERENCE_NOT_FOUND") {
            return reply.status(404).send({ error: { code: result.error } });
          }
          return reply.status(403).send({
            error: { code: "MODULE_DISABLED", metadata: { module: moduleCode } },
          });
        }
        if (!result.row) {
          return reply.status(404).send({ error: { code: "REFERENCE_NOT_FOUND" } });
        }

        const { beforeState, afterState, workspaceCurrency } = result.row;
        return historyEventDiff.parse({
          eventId: result.row.eventId,
          currency: diffCurrency(beforeState, afterState, workspaceCurrency),
          changes: result.changes,
        });
      } catch (error) {
        req.log.error({ err: error }, "record history diff read failed");
        return reply.status(500).send({ error: { code: "READ_FAILED" } });
      }
    },
  );
}
