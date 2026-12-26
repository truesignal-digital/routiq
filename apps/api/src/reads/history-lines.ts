import {
  canReadDocuments,
  canReadEntries,
  HISTORY_ENTITY_MODULE,
  seesStockValue,
  type CommandOrigin,
  type HistoryDiffChange,
  type HistoryEntityType,
  type HistoryEventType,
  type HistoryFieldChange,
  type HistoryItem,
  type HistoryParams,
  type HistoryPerson,
  type ListSort,
  type ModuleCode,
  type RecordArtifact,
  type Role,
  type VehicleHistoryItem,
  type VehicleHistoryKind,
} from "@routiq/contracts";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { AuthContext } from "../auth/types.js";
import {
  activities,
  activityAssetSegments,
  assetAvailabilityIntervals,
  auditEvents,
  branches,
  categories,
  commandSourceArtifacts,
  commands,
  documents,
  financialEntries,
  financialPostings,
  inventoryItems,
  memberships,
  meterReadings,
  movementLegs,
  notes,
  operationalIssues,
  payments,
  places,
  principals,
  stockLocations,
  stockMovements,
  vehicleWarranties,
  workOrders,
  workspaces,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { toActor } from "./actors.js";
import { readingBranchScope } from "./asset-readings.js";
import { encodeKeysetCursor, microsecondKey } from "./cursor.js";
import { presentChangesOf, shownChanges } from "./history-present.js";
import { commandArtifacts } from "./record-artifacts.js";
import { payersOfEntries, paymentParams } from "./history-payments.js";
import { diffCurrency, diffStates, lineChanges, noteCodeSql, noteSql, showsHistoryMoney } from "./history-state.js";
import { STOCK_READER_ROLES } from "./inventory-items.js";
import { readableEntrySql } from "./money-scope.js";
import { serializeMinor } from "./serialize-minor.js";
import { storeInScope } from "./stock-scope.js";
import { readableTripSql } from "./trip-scope.js";

/**
 * One engine behind every history: a vehicle's, a trip's, and any single
 * record's. A CTE lists the records in scope — the "subject set", one UNION ALL
 * branch per source — and joins the audit trail once, newest first, with the
 * keyset and the limit applied in the database.
 *
 * Why one statement rather than a query per source merged in code: a page is
 * one round trip instead of ~10 sequential ones (a transaction owns one
 * connection, and this is read on 2G); keyset pagination stays exact with the
 * limit in SQL instead of over-fetching limit+1 from every source and merging;
 * branch scope and module gates are each a predicate on a branch, decided
 * once; and every subject walks `audit_events_ws_entity_occurred_idx`. The
 * price is a longer statement, kept readable by building it from the typed
 * `SOURCES` list below and tested source by source.
 *
 * Each source also names the STORY its record belongs to, from the links the
 * records already hold: a repair to its problem, a part or a cost to its
 * repair, a leg to its trip. The page of stories (`history-stories.ts`) groups
 * by it, so a story is one row of one page whatever its length.
 */

export const historySort: ListSort<"occurredAt"> = { field: "occurredAt", direction: "desc" };

/** Which records a history is made of. */
export type HistoryScope =
  | { of: "vehicle"; assetId: string }
  | { of: "trip"; tripId: string }
  | { of: "record"; entityType: HistoryEntityType; entityId: string };

export interface HistoryContext {
  auth: AuthContext;
  modules: ReadonlySet<ModuleCode>;
  scope: HistoryScope;
  /**
   * Told as stories: a fact two records both logged for one act is said once,
   * and a part's cost is on the part's own line rather than on its entry's too.
   */
  told: boolean;
  /** The workspace's, whose midnight separates the days. */
  timezone: string;
}

interface HistorySource {
  entityType: HistoryEntityType;
  /** Null only for the vehicle itself, whose kind is read from each event. */
  kind: VehicleHistoryKind | null;
  /** Kinds this source can produce, for skipping it under a kind filter. */
  kinds: readonly VehicleHistoryKind[];
  /**
   * Roles that read this source at all, when not every role does: entries for
   * the roles that read them (row by row by their money scope, #264),
   * documents for everyone but the counter, parts for the roles with Stock.
   */
  visibleTo?: (role: Role) => boolean;
  /** One CTE branch, by `SUBJECT_COLUMNS`; undefined where the scope holds none of them. */
  subjects(context: HistoryContext): SQL | undefined;
}

const SUBJECT_COLUMNS = sql.raw(
  "entity_type, entity_id, kind, ref_number, amount_minor, currency, story, spent_minor, earned_minor, spent_to_approve_minor, earned_to_approve_minor, began_at, ended_at, dated",
);

/** The money columns of a record that has none. */
const NO_MONEY = sql.raw("null::bigint, null::text");
const NO_SUMS = sql.raw("null::bigint, null::bigint, null::bigint, null::bigint");

/**
 * When the thing itself took place, from the record's own dates: from and to a
 * moment, or on a day the record gives no hour for. `HAPPENED` says which steps
 * they are the date of.
 */
const daysOf = ({ began, ended, dated }: { began?: SQL | AnyPgColumn; ended?: SQL | AnyPgColumn; dated?: SQL | AnyPgColumn } = {}): SQL =>
  sql`${began ?? sql`null`}::timestamptz, ${ended ?? sql`null`}::timestamptz, ${dated ?? sql`null`}::date`;

const TRIP_DAYS = daysOf({ began: activities.startedAt, ended: activities.endedAt });
const LEG_DAYS = daysOf({ began: sql`coalesce(${movementLegs.departedAt}, ${movementLegs.arrivedAt})` });
const READING_DAYS = daysOf({ began: meterReadings.observedAt });
const ENTRY_DAYS = daysOf({ dated: financialEntries.economicDate });
const MOVEMENT_DAYS = daysOf({ dated: stockMovements.economicDate });
const ISSUE_DAYS = daysOf({ began: operationalIssues.reportedAt });
const INTERVAL_DAYS = daysOf({ began: assetAvailabilityIntervals.openedAt });
const PAYMENT_DAYS = daysOf({ dated: payments.paidOn });

/**
 * The steps a record's own dates speak for, by which date. Every other step
 * took place when it was recorded: an approval, a correction, a note, a role
 * given to somebody.
 */
const HAPPENED: Record<"began" | "ended" | "dated", readonly HistoryEventType[]> = {
  began: [
    "activity.created",
    "activity.started",
    "asset_availability.opened",
    "meter_reading.recorded",
    "movement_leg.recorded",
    "operational_issue.reported",
  ],
  ended: ["activity.closed", "activity.sheet_recorded"],
  dated: [
    "financial_entry.posted",
    "financial_entry.submitted",
    "payment.recorded",
    "stock_movement.issued",
    "stock_movement.opening_recorded",
    "stock_movement.received",
    "stock_movement.returned",
  ],
};

/**
 * The steps that never move a story to another day: what the office does to a
 * record afterwards. A July expense approved in December is still July's.
 */
const AFTERWARDS: readonly HistoryEventType[] = [
  "activity.reopened",
  "financial_entry.approved",
  "financial_entry.evidence_attached",
  "financial_entry.rejected",
  "financial_entry.reversal_posted",
  "financial_entry.reversed",
  "financial_entry.updated",
];

/** The outer activity carries this vehicle on one of its segments. */
const activityOnVehicle = (assetId: string): SQL => sql`exists (
  select 1 from ${activityAssetSegments}
  where ${activityAssetSegments.workspaceId} = ${activities.workspaceId}
    and ${activityAssetSegments.activityId} = ${activities.id}
    and ${activityAssetSegments.assetId} = ${assetId}
)`;

/** The trips in scope, as a condition on the outer `activities` row. */
function tripInScope(scope: HistoryScope): SQL | undefined {
  if (scope.of === "vehicle") return activityOnVehicle(scope.assetId);
  if (scope.of === "trip") return sql`${activities.id} = ${scope.tripId}`;
  return undefined;
}

/** The lines of an entry that are about this vehicle or this trip. */
function postingInScope(scope: HistoryScope): SQL | undefined {
  if (scope.of === "vehicle") return sql`${financialPostings.assetId} = ${scope.assetId}`;
  if (scope.of === "trip") return sql`${financialPostings.activityId} = ${scope.tripId}`;
  return undefined;
}

/** A repair's story starts at the problem it answers, or at the repair itself. */
const repairStorySql = sql`case when ${workOrders.issueId} is null
  then 'work_order:' || ${workOrders.id}
  else 'operational_issue:' || ${workOrders.issueId} end`;

/** The story of the repair `workOrderId` names, when that repair is this vehicle's. */
function storyOfRepair({ auth, scope, modules }: HistoryContext, workOrderId: AnyPgColumn): SQL {
  if (scope.of !== "vehicle" || !modules.has("MAINTENANCE")) return sql`null::text`;
  return sql`(
    select ${repairStorySql} from ${workOrders}
    where ${workOrders.workspaceId} = ${auth.workspaceId}
      and ${workOrders.id} = ${workOrderId}
      and ${workOrders.assetId} = ${scope.assetId}
  )`;
}

/** The story of the trip `activityId` names, when the caller may read that trip. */
function storyOfTrip({ auth, modules }: HistoryContext, activityId: AnyPgColumn): SQL {
  if (!modules.has("ACTIVITIES")) return sql`null::text`;
  return sql`(
    select 'activity:' || ${activities.id} from ${activities}
    where ${activities.id} = ${activityId} and ${readableTripSql(auth)}
  )`;
}

/** The story of the outer `financial_entries` row: its repair's, else its trip's, else its own. */
function storyOfEntry(context: HistoryContext): SQL {
  const oneOf = (column: AnyPgColumn, story: SQL) => sql`(
    select found.story from (
      select ${story} as story, ${financialPostings.id} as posting_id from ${financialPostings}
      where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
        and ${financialPostings.financialEntryId} = ${financialEntries.id}
        and ${postingInScope(context.scope)} and ${column} is not null
    ) found where found.story is not null order by found.posting_id limit 1
  )`;
  return sql`coalesce(
    ${oneOf(financialPostings.workOrderId, storyOfRepair(context, financialPostings.workOrderId))},
    ${oneOf(financialPostings.activityId, storyOfTrip(context, financialPostings.activityId))},
    'financial_entry:' || coalesce(${financialEntries.reversesEntryId}, ${financialEntries.id})
  )`;
}

/** The parts this caller may see go in and out of the vehicle's repairs. */
function readableStockSql(auth: AuthContext): SQL {
  return sql`exists (
    select 1 from ${stockLocations}
    where ${stockLocations.workspaceId} = ${stockMovements.workspaceId}
      and ${stockLocations.id} = ${stockMovements.locationId}
      and ${storeInScope(auth)}
  )`;
}

const readsStock = ({ auth, modules }: HistoryContext): boolean =>
  modules.has("INVENTORY") && STOCK_READER_ROLES.includes(auth.role);

/**
 * Every source, with the branch rule the record history applies to its entity
 * type (#58): an activity and its legs and segments by the caller's trip scope
 * (their branches, a driver's own trips only, #545), a
 * financial entry by its own, a reading taken during a job by the job's, a
 * stock movement by its store's, and
 * everything the vehicle owns outright by the vehicle's — already checked.
 */
const SOURCES: readonly HistorySource[] = [
  {
    entityType: "asset",
    kind: null,
    kinds: ["ASSIGNMENTS", "LIFECYCLE"],
    subjects: ({ scope }) =>
      scope.of === "vehicle"
        ? sql`select 'asset'::text, ${scope.assetId}::uuid, null::text, null::text, ${NO_MONEY}, null::text, ${NO_SUMS}, ${daysOf()}`
        : undefined,
  },
  {
    entityType: "activity",
    kind: "TRIPS",
    kinds: ["TRIPS"],
    subjects: ({ auth, scope }) => sql`
      select 'activity'::text, ${activities.id}, 'TRIPS'::text, ${activities.activityNumber}, ${NO_MONEY},
        'activity:' || ${activities.id}, ${NO_SUMS}, ${TRIP_DAYS}
      from ${activities}
      where ${tripInScope(scope)}
        and ${readableTripSql(auth)}`,
  },
  {
    entityType: "movement_leg",
    kind: "TRIPS",
    kinds: ["TRIPS"],
    subjects: ({ auth, scope }) => sql`
      select 'movement_leg'::text, ${movementLegs.id}, 'TRIPS'::text, ${activities.activityNumber}, ${NO_MONEY},
        'activity:' || ${activities.id}, ${NO_SUMS}, ${LEG_DAYS}
      from ${movementLegs}
      inner join ${activities}
        on ${activities.workspaceId} = ${movementLegs.workspaceId}
        and ${activities.id} = ${movementLegs.activityId}
      where ${movementLegs.workspaceId} = ${auth.workspaceId}
        and ${tripInScope(scope)}
        and ${readableTripSql(auth)}`,
  },
  {
    entityType: "activity_asset_segment",
    kind: "TRIPS",
    kinds: ["TRIPS"],
    subjects: ({ auth, scope }) => sql`
      select 'activity_asset_segment'::text, ${activityAssetSegments.id}, 'TRIPS'::text, ${activities.activityNumber}, ${NO_MONEY},
        'activity:' || ${activities.id}, ${NO_SUMS}, ${daysOf({ began: activityAssetSegments.startedAt, ended: activityAssetSegments.endedAt })}
      from ${activityAssetSegments}
      inner join ${activities}
        on ${activities.workspaceId} = ${activityAssetSegments.workspaceId}
        and ${activities.id} = ${activityAssetSegments.activityId}
      where ${activityAssetSegments.workspaceId} = ${auth.workspaceId}
        and ${scope.of === "vehicle" ? sql`${activityAssetSegments.assetId} = ${scope.assetId}` : tripInScope(scope)}
        and ${readableTripSql(auth)}`,
  },
  {
    entityType: "meter_reading",
    kind: "READINGS",
    kinds: ["READINGS"],
    subjects: (context) => {
      const { auth, scope } = context;
      const branches = readingBranchScope(auth);
      return sql`
        select 'meter_reading'::text, ${meterReadings.id}, 'READINGS'::text, null::text, ${NO_MONEY},
          coalesce(${storyOfTrip(context, meterReadings.activityId)}, 'meter_reading:' || ${meterReadings.id}), ${NO_SUMS}, ${READING_DAYS}
        from ${meterReadings}
        where ${meterReadings.workspaceId} = ${auth.workspaceId}
          and ${scope.of === "vehicle" ? sql`${meterReadings.assetId} = ${scope.assetId}` : scope.of === "trip" ? sql`${meterReadings.activityId} = ${scope.tripId}` : sql`false`}
          ${branches ? sql`and ${branches}` : sql``}`;
    },
  },
  {
    entityType: "document",
    kind: "DOCUMENTS",
    kinds: ["DOCUMENTS"],
    visibleTo: canReadDocuments,
    subjects: ({ auth, scope }) =>
      scope.of === "vehicle"
        ? sql`
          select 'document'::text, ${documents.id}, 'DOCUMENTS'::text, ${documents.documentNumber}, ${NO_MONEY},
            'document:' || ${documents.id}, ${NO_SUMS}, ${daysOf()}
          from ${documents}
          where ${documents.workspaceId} = ${auth.workspaceId}
            and ${documents.assetId} = ${scope.assetId}`
        : undefined,
  },
  {
    entityType: "vehicle_warranty",
    // LIFECYCLE: a warranty is a fact of the vehicle, so it stays with Documents off.
    kind: "LIFECYCLE",
    kinds: ["LIFECYCLE"],
    visibleTo: canReadDocuments,
    subjects: ({ auth, scope }) =>
      scope.of === "vehicle"
        ? sql`
          select 'vehicle_warranty'::text, ${vehicleWarranties.id}, 'LIFECYCLE'::text, null::text, ${NO_MONEY},
            'vehicle_warranty:' || ${vehicleWarranties.id}, ${NO_SUMS}, ${daysOf()}
          from ${vehicleWarranties}
          where ${vehicleWarranties.workspaceId} = ${auth.workspaceId}
            and ${vehicleWarranties.assetId} = ${scope.assetId}`
        : undefined,
  },
  {
    entityType: "financial_entry",
    kind: "MONEY",
    kinds: ["MONEY"],
    visibleTo: canReadEntries,
    subjects: (context) => {
      const { auth, scope } = context;
      const inScope = postingInScope(scope);
      const share = (only: SQL) => sql`(
        select sum(${financialPostings.amountMinor}) from ${financialPostings}
        where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
          and ${financialPostings.financialEntryId} = ${financialEntries.id}
          and ${inScope} ${only}
      )::bigint`;
      const ofDirection = (direction: "EXPENSE" | "REVENUE") => share(sql`and ${financialPostings.direction} = ${direction}`);
      // A cancelled entry and the one that cancels it add up to nothing: neither counts.
      const posted = (direction: "EXPENSE" | "REVENUE") => sql`case
        when ${financialEntries.status} = 'POSTED' and ${financialEntries.reversesEntryId} is null then ${ofDirection(direction)}
        when ${financialEntries.status} in ('POSTED', 'REVERSED') and ${financialEntries.direction} = ${direction} then 0::bigint
      end`;
      const toApprove = (direction: "EXPENSE" | "REVENUE") => sql`case
        when ${financialEntries.status} = 'SUBMITTED' then ${ofDirection(direction)}
      end`;
      return sql`
        select 'financial_entry'::text, ${financialEntries.id}, 'MONEY'::text, ${financialEntries.entryNumber},
          ${share(sql``)}, ${financialEntries.currency}::text,
          ${storyOfEntry(context)},
          ${posted("EXPENSE")}, ${posted("REVENUE")}, ${toApprove("EXPENSE")}, ${toApprove("REVENUE")}, ${ENTRY_DAYS}
        from ${financialEntries}
        where ${financialEntries.workspaceId} = ${auth.workspaceId}
          and exists (
            select 1 from ${financialPostings}
            where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
              and ${financialPostings.financialEntryId} = ${financialEntries.id}
              and ${inScope}
          )
          and ${readableEntrySql(auth)}
          ${
            context.told && scope.of === "vehicle" && readsStock(context)
              ? sql`and not exists (
                  select 1 from ${stockMovements}
                  where ${stockMovements.workspaceId} = ${financialEntries.workspaceId}
                    and ${stockMovements.financialEntryId} = ${financialEntries.id}
                    and ${stockMovements.assetId} = ${scope.assetId}
                    and ${readableStockSql(auth)}
                )`
              : sql``
          }`;
    },
  },
  {
    entityType: "payment",
    kind: "MONEY",
    kinds: ["MONEY"],
    visibleTo: canReadEntries,
    // Whoever may read an expense may read what was paid for it (ADR-0019), so
    // a payment comes in through an expense the caller reads, in that expense's story.
    subjects: (context) => sql`
      select 'payment'::text, ${payments.id}, 'MONEY'::text, null::text, ${payments.amountMinor}, ${payments.currency}::text,
        paid_for.story, ${NO_SUMS}, ${PAYMENT_DAYS}
      from ${payments}
      inner join lateral (
        select ${storyOfEntry(context)} as story from ${financialEntries}
        where ${financialEntries.settlementId} = ${payments.settlementId}
          and ${financialEntries.reversesEntryId} is null
          and exists (
            select 1 from ${financialPostings}
            where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
              and ${financialPostings.financialEntryId} = ${financialEntries.id}
              and ${postingInScope(context.scope)}
          )
          and ${readableEntrySql(context.auth)}
        order by ${financialEntries.id} limit 1
      ) paid_for on true
      where ${payments.workspaceId} = ${context.auth.workspaceId}`,
  },
  {
    entityType: "stock_movement",
    kind: "STOCK",
    kinds: ["STOCK"],
    visibleTo: (role) => STOCK_READER_ROLES.includes(role),
    subjects: (context) => {
      const { auth, scope } = context;
      if (scope.of !== "vehicle") return undefined;
      // Out of the store is a cost to the vehicle: the movement's sign, turned round (#834 for who sees it).
      const cost = seesStockValue(auth.role) ? sql`-${stockMovements.valueMinor}` : sql`null::bigint`;
      return sql`
        select 'stock_movement'::text, ${stockMovements.id}, 'STOCK'::text, '#' || ${stockMovements.movementNumber},
          ${cost}, ${stockMovements.currency}::text,
          coalesce(
            ${storyOfRepair(context, stockMovements.workOrderId)},
            'stock_movement:' || coalesce(${stockMovements.reversesMovementId}, ${stockMovements.id})
          ),
          ${cost}, null::bigint, null::bigint, null::bigint, ${MOVEMENT_DAYS}
        from ${stockMovements}
        where ${stockMovements.workspaceId} = ${auth.workspaceId}
          and ${stockMovements.assetId} = ${scope.assetId}
          and ${readableStockSql(auth)}`;
    },
  },
  {
    entityType: "operational_issue",
    kind: "MAINTENANCE",
    kinds: ["MAINTENANCE"],
    subjects: ({ auth, scope }) =>
      scope.of === "vehicle"
        ? sql`
          select 'operational_issue'::text, ${operationalIssues.id}, 'MAINTENANCE'::text, null::text, ${NO_MONEY},
            'operational_issue:' || ${operationalIssues.id}, ${NO_SUMS}, ${ISSUE_DAYS}
          from ${operationalIssues}
          where ${operationalIssues.workspaceId} = ${auth.workspaceId}
            and ${operationalIssues.assetId} = ${scope.assetId}`
        : undefined,
  },
  {
    entityType: "work_order",
    kind: "MAINTENANCE",
    kinds: ["MAINTENANCE"],
    subjects: ({ auth, scope }) =>
      scope.of === "vehicle"
        ? sql`
          select 'work_order'::text, ${workOrders.id}, 'MAINTENANCE'::text, null::text, ${NO_MONEY},
            ${repairStorySql}, ${NO_SUMS}, ${daysOf()}
          from ${workOrders}
          where ${workOrders.workspaceId} = ${auth.workspaceId}
            and ${workOrders.assetId} = ${scope.assetId}`
        : undefined,
  },
  {
    entityType: "asset_availability_interval",
    kind: "MAINTENANCE",
    kinds: ["MAINTENANCE"],
    subjects: ({ auth, scope }) =>
      scope.of === "vehicle"
        ? sql`
          select 'asset_availability_interval'::text, ${assetAvailabilityIntervals.id}, 'MAINTENANCE'::text, null::text, ${NO_MONEY},
            'operational_issue:' || ${assetAvailabilityIntervals.openedByIssueId}, ${NO_SUMS}, ${INTERVAL_DAYS}
          from ${assetAvailabilityIntervals}
          where ${assetAvailabilityIntervals.workspaceId} = ${auth.workspaceId}
            and ${assetAvailabilityIntervals.assetId} = ${scope.assetId}`
        : undefined,
  },
  {
    entityType: "note",
    kind: "NOTES",
    kinds: ["NOTES"],
    subjects: ({ auth, scope }) =>
      scope.of === "vehicle"
        ? sql`
          select 'note'::text, ${notes.id}, 'NOTES'::text, null::text, ${NO_MONEY},
            'note:' || ${notes.id}, ${NO_SUMS}, ${daysOf()}
          from ${notes}
          where ${notes.workspaceId} = ${auth.workspaceId}
            and ${notes.entityType} = 'asset'
            and ${notes.entityId} = ${scope.assetId}`
        : undefined,
  },
];

/** The sources this caller may see under this filter: module on, role allowed, kind asked for. */
export function activeSources(
  modules: ReadonlySet<ModuleCode>,
  auth: AuthContext,
  kinds: readonly VehicleHistoryKind[] | undefined,
): HistorySource[] {
  return SOURCES.filter(
    (source) =>
      modules.has(HISTORY_ENTITY_MODULE[source.entityType]) &&
      (source.visibleTo === undefined || source.visibleTo(auth.role)) &&
      (kinds === undefined || source.kinds.some((kind) => kinds.includes(kind))),
  );
}

/** A single record's own history: the caller has already been let in to it. */
function recordSubjects(auth: AuthContext, entityType: HistoryEntityType, entityId: string): SQL[] {
  const kind = SOURCES.find((source) => source.entityType === entityType)?.kind ?? null;
  const none = sql`null::text`;
  const own = ({ number = none, amount = sql`null::bigint`, currency = none, days = daysOf(), from = sql`` }: {
    number?: SQL;
    amount?: SQL;
    currency?: SQL;
    days?: SQL;
    from?: SQL;
  }) => sql`
    select ${entityType}::text, ${entityId}::uuid, ${kind}::text, ${number}, ${amount}, ${currency}, null::text, ${NO_SUMS}, ${days}
    from (values (1)) one ${from}`;
  const itself = (table: PgTable & { workspaceId: AnyPgColumn; id: AnyPgColumn }) =>
    sql`left join ${table} on ${table.workspaceId} = ${auth.workspaceId} and ${table.id} = ${entityId}`;
  switch (entityType) {
    case "financial_entry":
      return [
        own({
          number: sql`${financialEntries.entryNumber}`,
          amount: sql`(
            select sum(${financialPostings.amountMinor}) from ${financialPostings}
            where ${financialPostings.workspaceId} = ${financialEntries.workspaceId}
              and ${financialPostings.financialEntryId} = ${financialEntries.id}
          )::bigint`,
          currency: sql`${financialEntries.currency}::text`,
          days: ENTRY_DAYS,
          from: itself(financialEntries),
        }),
        // What was paid for it is part of what happened to it.
        sql`
          select 'payment'::text, ${payments.id}, 'MONEY'::text, null::text, ${payments.amountMinor}, ${payments.currency}::text,
            null::text, ${NO_SUMS}, ${PAYMENT_DAYS}
          from ${payments}
          inner join ${financialEntries}
            on ${financialEntries.workspaceId} = ${payments.workspaceId}
            and ${financialEntries.settlementId} = ${payments.settlementId}
          where ${payments.workspaceId} = ${auth.workspaceId} and ${financialEntries.id} = ${entityId}`,
      ];
    case "stock_movement":
      return [
        own({
          number: sql`'#' || ${stockMovements.movementNumber}`,
          ...(seesStockValue(auth.role) ? { amount: sql`-${stockMovements.valueMinor}` } : {}),
          currency: sql`${stockMovements.currency}::text`,
          days: MOVEMENT_DAYS,
          from: itself(stockMovements),
        }),
      ];
    case "payment":
      return [
        own({
          amount: sql`${payments.amountMinor}`,
          currency: sql`${payments.currency}::text`,
          days: PAYMENT_DAYS,
          from: itself(payments),
        }),
      ];
    case "activity":
      return [own({ number: sql`${activities.activityNumber}`, days: TRIP_DAYS, from: itself(activities) })];
    case "movement_leg":
      return [own({ days: LEG_DAYS, from: itself(movementLegs) })];
    case "meter_reading":
      return [own({ days: READING_DAYS, from: itself(meterReadings) })];
    case "operational_issue":
      return [own({ days: ISSUE_DAYS, from: itself(operationalIssues) })];
    case "asset_availability_interval":
      return [own({ days: INTERVAL_DAYS, from: itself(assetAvailabilityIntervals) })];
    case "document":
      return [own({ number: sql`${documents.documentNumber}`, from: itself(documents) })];
    case "vehicle_warranty":
      return [own({ from: itself(vehicleWarranties) })];
    default:
      return [own({})];
  }
}

/**
 * One act two records logged, as `[the line left out, the lines that say it]`.
 * Dropped only when the caller sees the other line: a driver whose expense the
 * office cancelled still reads that it was cancelled.
 */
const SAID_BY: ReadonlyArray<readonly [HistoryEventType, readonly HistoryEventType[]]> = [
  ["asset_availability.closed", ["work_order.asset_released"]],
  ["asset_availability.opened", ["operational_issue.reported", "operational_issue.severity_raised"]],
  ["financial_entry.reversed", ["financial_entry.reversal_posted"]],
  ["operational_issue.resolved", ["work_order.completed", "work_order.completion_approved"]],
  ["operational_issue.taken", ["work_order.created", "work_order.submitted"]],
  ["work_order.completion_rejected", ["operational_issue.sent_back", "operational_issue.reported"]],
];

/**
 * The CTEs every history starts from: `s`, the records in scope, and `e`, the
 * events on them this caller may read. Undefined when nothing is in scope.
 */
export function visibleEventsSql(
  context: HistoryContext,
  kinds?: readonly VehicleHistoryKind[],
): SQL | undefined {
  const { auth, modules, scope } = context;
  const branches =
    scope.of === "record"
      ? recordSubjects(auth, scope.entityType, scope.entityId)
      : activeSources(modules, auth, kinds).flatMap((source) => source.subjects(context) ?? []);
  if (branches.length === 0) return undefined;

  const list = (types: readonly string[]) => sql.join(types.map((type) => sql`${type}`), sql`, `);
  const earlier = alias(auditEvents, "earlier_event");
  const reclosed = sql`(${auditEvents.eventType} = 'activity.closed' and exists (
    select 1 from ${auditEvents} ${sql.identifier("earlier_event")}
    where ${earlier.workspaceId} = ${auth.workspaceId}
      and ${earlier.entityType} = 'activity'
      and ${earlier.entityId} = s.entity_id
      and ${earlier.eventType} = 'activity.reopened'
      and ${earlier.occurredAt} < ${auditEvents.occurredAt}
  ))`;
  const recorded = sql`
    select
      ${auditEvents.id} as event_id,
      ${auditEvents.eventType} as event_type,
      ${auditEvents.occurredAt} as occurred_at,
      ${auditEvents.tenantActorPrincipalId} as principal_id,
      ${auditEvents.commandId} as command_id,
      s.entity_type, s.entity_id, s.ref_number, s.amount_minor, s.currency,
      case when s.entity_type <> 'asset' then s.kind
        when ${auditEvents.eventType} = 'asset.assigned' then 'ASSIGNMENTS'
        else 'LIFECYCLE' end as kind,
      coalesce(s.story, 'event:' || ${auditEvents.id}) as story,
      case
        when ${auditEvents.eventType} in (${list(HAPPENED.began)}) then s.began_at
        when ${auditEvents.eventType} = 'activity.asset_substituted' then (
          select min(${activityAssetSegments.startedAt}) from ${activityAssetSegments}
          where ${activityAssetSegments.workspaceId} = ${auditEvents.workspaceId}
            and ${activityAssetSegments.createdByCommandId} = ${auditEvents.commandId}
        )
        -- Closing a trip again, once reopened, is the office's work of that day.
        when ${reclosed} then null
        when ${auditEvents.eventType} in (${list(HAPPENED.ended)}) then coalesce(s.ended_at, s.began_at) end as moment,
      case when ${auditEvents.eventType} in (${list(HAPPENED.dated)}) then s.dated end as dated,
      ${auditEvents.eventType} in (${list(AFTERWARDS)}) or ${reclosed} or s.entity_type = 'payment'
        or (s.entity_type = 'financial_entry' and coalesce(s.story, '') not like 'financial_entry:%') as afterwards,
      ${context.timezone}::text as timezone
    from s
    inner join ${auditEvents}
      on ${auditEvents.workspaceId} = ${auth.workspaceId}
      and ${auditEvents.entityType} = s.entity_type
      and ${auditEvents.entityId} = s.entity_id`;
  // Something recorded within the minute happened as it was recorded, and nothing
  // happens after it was. A day with no hour takes the hour it was recorded at,
  // which keeps the lines of one day in the order they were written.
  const events = sql`
    select happened.*, (happened.sort_at at time zone happened.timezone)::date as happened_on
    from (
      select recorded.*,
        case
          when recorded.moment < recorded.occurred_at - interval '1 minute' then recorded.moment
          when recorded.dated < (recorded.occurred_at at time zone recorded.timezone)::date
            then (recorded.dated + (recorded.occurred_at at time zone recorded.timezone)::time) at time zone recorded.timezone
          else recorded.occurred_at
        end as sort_at,
        coalesce(recorded.dated < (recorded.occurred_at at time zone recorded.timezone)::date, false) as day_only
      from (${recorded}) recorded
    ) happened`;
  const subjects = sql`s(${SUBJECT_COLUMNS}) as (${sql.join(branches.map((branch) => sql`(${branch})`), sql` union all `)})`;
  if (!context.told) return sql`${subjects}, e as (${events})`;

  const saidTwice = sql.join(
    SAID_BY.map(
      ([left, said]) => sql`(seen.event_type = ${left} and bool_or(seen.event_type in (${list(said)})) over (partition by seen.command_id))`,
    ),
    sql` or `,
  );
  return sql`${subjects},
    seen as (${events}),
    e as (select * from (select seen.*, (${saidTwice}) as said_twice from seen) told where not told.said_twice)`;
}

/** `microsecondKey` for a moment worked out in the statement. */
export const momentKey = (moment: SQL): SQL =>
  sql`to_char(${moment} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Which lines a reader asked for. */
export interface LineFilter {
  kinds?: readonly VehicleHistoryKind[] | undefined;
  person?: string | undefined;
  /** Calendar days of the company, both included. */
  from?: string | undefined;
  to?: string | undefined;
}

/** The filter as conditions on `e`: what a line is about and who wrote it, and the days it happened on. */
export function lineFilterSql({ told }: HistoryContext, { kinds, person, from, to }: LineFilter): { about: SQL; within: SQL } {
  const about: SQL[] = [sql`true`];
  if (kinds !== undefined) {
    const asked = sql`e.kind in (${sql.join(kinds.map((kind) => sql`${kind}`), sql`, `)})`;
    // The part's line stands for its cost, so asking for money finds it.
    about.push(
      told && kinds.includes("MONEY") ? sql`(${asked} or (e.kind = 'STOCK' and e.amount_minor is not null))` : asked,
    );
  }
  if (person !== undefined) about.push(sql`e.principal_id = ${person}::uuid`);
  const within: SQL[] = [sql`true`];
  if (from !== undefined) within.push(sql`e.happened_on >= ${from}::date`);
  if (to !== undefined) within.push(sql`e.happened_on <= ${to}::date`);
  return { about: sql.join(about, sql` and `), within: sql.join(within, sql` and `) };
}

/** Everybody who appears in the history, by name: the choices of its person filter. */
export async function peopleIn(
  tx: TenantTx,
  context: HistoryContext,
  story?: string,
): Promise<HistoryPerson[]> {
  const events = visibleEventsSql(context);
  if (events === undefined) return [];
  const result = await tx.execute(sql`
    with ${events}
    select ${principals.id} as principal_id, ${principals.displayName} as display_name
    from ${principals}
    where ${principals.id} in (select e.principal_id from e ${story === undefined ? sql`` : sql`where e.story = ${story}`})
    order by ${principals.displayName}, ${principals.id}
  `);
  return (result.rows as unknown as Array<{ principal_id: string; display_name: string }>).map((row) => ({
    principalId: row.principal_id,
    displayName: row.display_name,
  }));
}

interface EventRow extends Subject {
  event_id: string;
  event_type: string;
  occurred_at_key: string;
  /** Where the line stands: when it happened. */
  sort_key: string;
  day_only: boolean;
  happened_on: string;
  recorded_on: string;
  scope: "WORKSPACE" | "PLATFORM";
  principal_id: string | null;
  display_name: string | null;
  origin: CommandOrigin;
  command_id: string;
  command_type: string;
  command_version: string;
  client_occurred_at: string | null;
  ref_number: string | null;
  amount_minor: string | null;
  currency: string | null;
  workspace_currency: string;
  kind: VehicleHistoryKind | null;
  note: string | null;
  note_code: string | null;
  changed_fields: string[] | null;
  before_state: unknown;
  after_state: unknown;
}

interface LineSelection {
  /** Restricts to one story's lines. */
  story?: string | undefined;
  /** These events and no others, whatever the filter: a page's newest lines. */
  eventIds?: readonly string[];
  filter?: LineFilter;
  cursor?: { value: string; id: string } | undefined;
  limit: number;
}

/** One page of lines, newest first, and where the next page starts. */
export async function readLines(
  tx: TenantTx,
  context: HistoryContext,
  { story, eventIds, filter = {}, cursor, limit }: LineSelection,
): Promise<{ lines: HistoryItem[]; nextCursor: string | null }> {
  // A kind filter names its sources, so the others are not even read; a story spans kinds.
  const events = visibleEventsSql(context, context.told ? undefined : filter.kinds);
  if (events === undefined || eventIds?.length === 0) return { lines: [], nextCursor: null };
  const { about, within } = lineFilterSql(context, filter);
  const conditions = [about, within];
  if (story !== undefined) conditions.push(sql`e.story = ${story}`);
  if (eventIds !== undefined) {
    conditions.push(sql`e.event_id in (${sql.join(eventIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
  }
  if (cursor !== undefined) {
    conditions.push(sql`(
      e.sort_at < ${cursor.value}::timestamptz
      or (e.sort_at = ${cursor.value}::timestamptz and e.event_id > ${cursor.id}::uuid)
    )`);
  }
  const result = await tx.execute(sql`
    with ${events},
    page as (
      select * from e where ${sql.join(conditions, sql` and `)}
      order by e.sort_at desc, e.event_id asc
      limit ${limit + 1}
    )
    select
      page.event_id, page.event_type, page.principal_id, page.command_id,
      page.entity_type, page.entity_id, page.ref_number, page.amount_minor::text as amount_minor,
      page.currency, page.kind,
      ${microsecondKey(auditEvents.occurredAt)} as occurred_at_key,
      ${momentKey(sql`page.sort_at`)} as sort_key,
      page.day_only, page.happened_on::text as happened_on,
      (page.occurred_at at time zone page.timezone)::date::text as recorded_on,
      ${auditEvents.scope} as scope,
      ${principals.displayName} as display_name,
      ${commands.origin} as origin,
      ${commands.commandType} as command_type,
      ${commands.commandVersion} as command_version,
      ${microsecondKey(commands.clientOccurredAt)} as client_occurred_at,
      ${workspaces.defaultCurrency} as workspace_currency,
      ${auditEvents.changedFields} as changed_fields,
      ${auditEvents.beforeState} as before_state,
      ${auditEvents.afterState} as after_state,
      ${noteSql()} as note,
      ${noteCodeSql()} as note_code
    from page
    inner join ${auditEvents}
      on ${auditEvents.workspaceId} = ${context.auth.workspaceId}
      and ${auditEvents.id} = page.event_id
    inner join ${commands}
      on ${commands.workspaceId} = ${auditEvents.workspaceId}
      and ${commands.id} = ${auditEvents.commandId}
    inner join ${workspaces} on ${workspaces.id} = ${auditEvents.workspaceId}
    -- The masking column, not the actor's: NULL for PLATFORM events, so the
    -- vendor operator's identity never crosses the tenant line.
    left join ${principals} on ${principals.id} = page.principal_id
    order by page.sort_at desc, page.event_id asc
  `);
  const rows = result.rows as unknown as EventRow[];
  const pageRows = rows.slice(0, limit);
  const last = pageRows[pageRows.length - 1];
  return {
    lines: await toLines(tx, context, pageRows),
    nextCursor:
      rows.length > limit && last ? encodeKeysetCursor(historySort, last.sort_key, last.event_id) : null,
  };
}

async function toLines(tx: TenantTx, { auth, modules }: HistoryContext, rows: readonly EventRow[]): Promise<HistoryItem[]> {
  const params = await lineParams(tx, auth.workspaceId, rows);
  const replaced = await replacedValues(tx, auth.workspaceId, rows);
  const files = await eventFiles(tx, auth.workspaceId, rows);
  const changes = await presentChangesOf(
    tx,
    auth.workspaceId,
    rows.map((row) => ({
      entityType: row.entity_type,
      changes: [
        ...(replaced.get(row.event_id) ?? []),
        ...lineChanges(row.entity_type, row.before_state, row.after_state),
      ],
      showMoney: showsHistoryMoney(row.entity_type, auth, modules),
    })),
  );
  return rows.map((row, index) => {
    const shown = changes[index] ?? [];
    return {
      eventId: row.event_id,
      eventType: row.event_type,
      kind: row.kind,
      occurredAt: new Date(row.occurred_at_key).toISOString(),
      happenedOn: row.happened_on,
      happenedAt: row.day_only ? null : new Date(row.sort_key).toISOString(),
      recordedOn: row.recorded_on === row.happened_on ? null : row.recorded_on,
      actor: toActor({ principalId: row.principal_id, displayName: row.display_name, scope: row.scope }),
      origin: row.origin,
      subject: { entityType: row.entity_type, id: row.entity_id, number: row.ref_number },
      amountMinor: row.amount_minor === null ? null : serializeMinor(BigInt(row.amount_minor)),
      currency:
        row.amount_minor !== null
          ? row.currency
          : shown.some(holdsMoney)
            ? diffCurrency(row.before_state, row.after_state, row.workspace_currency)
            : null,
      params: params.get(row.event_id) ?? {},
      note: row.note,
      noteCode: row.note_code,
      changes: shown,
      files: files.get(row.event_id) ?? [],
      command: {
        id: row.command_id,
        name: row.command_type,
        version: row.command_version,
        origin: row.origin,
        clientOccurredAt: row.client_occurred_at === null ? null : new Date(row.client_occurred_at).toISOString(),
      },
      changedFields: row.changed_fields ?? [],
      shownFields: shownChanges(
        row.entity_type,
        diffStates(row.entity_type, row.before_state, row.after_state),
        { showMoney: showsHistoryMoney(row.entity_type, auth, modules) },
      ).map((change) => change.field),
    };
  });
}

/** The records whose own read already gives out every file of the call that wrote them. */
const FILES_OF_THEIR_OWN: readonly HistoryEntityType[] = [
  "document",
  "financial_entry",
  "stock_movement",
  "vehicle_warranty",
];
const FILES_BESIDE: readonly HistoryEntityType[] = ["meter_reading", "operational_issue", "work_order"];

/**
 * The files sent with each event, by event id. A call that also wrote an entry
 * sent a receipt, and a receipt shows a price: only the entry's line has it.
 */
export async function eventFiles(
  tx: TenantTx,
  workspaceId: string,
  rows: ReadonlyArray<Pick<EventRow, "event_id" | "command_id" | "entity_type">>,
): Promise<Map<string, RecordArtifact[]>> {
  const beside = rows.filter((row) => FILES_BESIDE.includes(row.entity_type)).map((row) => row.command_id);
  const withEntry = new Set(
    beside.length === 0
      ? []
      : (
          await tx
            .selectDistinct({ commandId: auditEvents.commandId })
            .from(auditEvents)
            .where(
              and(
                eq(auditEvents.workspaceId, workspaceId),
                inArray(auditEvents.commandId, [...new Set(beside)]),
                eq(auditEvents.entityType, "financial_entry"),
              ),
            )
        ).map((event) => event.commandId),
  );
  const carrying = rows.filter(
    (row) =>
      FILES_OF_THEIR_OWN.includes(row.entity_type) ||
      (FILES_BESIDE.includes(row.entity_type) && !withEntry.has(row.command_id)),
  );
  const byCommand = await commandArtifacts(tx, workspaceId, carrying.map((row) => row.command_id));
  return new Map(carrying.map((row) => [row.event_id, byCommand.get(row.command_id) ?? []]));
}

const holdsMoney = (change: HistoryDiffChange): boolean => change.kind === "MONEY" || change.kind === "LINES";

/** A line as a vehicle's history serves it: without the call that wrote it. */
export function toVehicleLine(line: HistoryItem): VehicleHistoryItem {
  const { command: _command, changedFields: _changed, shownFields: _shown, kind, ...rest } = line;
  if (kind === null) throw new Error(`a vehicle's history holds a line of no kind: ${line.eventType}`);
  return { ...rest, kind };
}

/**
 * The value a correction or a renewal took the place of. Both write a new
 * record and leave the old one alone, so the old value is on that record and
 * not in the event.
 */
async function replacedValues(
  tx: TenantTx,
  workspaceId: string,
  rows: readonly EventRow[],
): Promise<Map<string, HistoryFieldChange[]>> {
  const found = new Map<string, HistoryFieldChange[]>();
  const readings = rows.filter((row) => row.event_type === "meter_reading.corrected");
  if (readings.length > 0) {
    const newer = alias(meterReadings, "newer_reading");
    for (const pair of await tx
      .select({ id: newer.id, before: meterReadings.value, after: newer.value })
      .from(newer)
      .innerJoin(
        meterReadings,
        and(eq(meterReadings.workspaceId, newer.workspaceId), eq(meterReadings.supersededById, newer.id)),
      )
      .where(and(eq(newer.workspaceId, workspaceId), inArray(newer.id, readings.map((row) => row.entity_id))))) {
      for (const row of readings.filter((reading) => reading.entity_id === pair.id)) {
        found.set(row.event_id, [
          { field: "value", kind: "VALUE", before: serializeMinor(pair.before), after: serializeMinor(pair.after) },
        ]);
      }
    }
  }
  const renewals = rows.filter((row) => row.event_type === "document.renewed");
  if (renewals.length > 0) {
    const older = alias(documents, "older_document");
    for (const pair of await tx
      .select({ id: documents.id, before: older.expiresAt, after: documents.expiresAt })
      .from(documents)
      .innerJoin(
        older,
        and(eq(older.workspaceId, documents.workspaceId), eq(older.id, documents.supersedesDocumentId)),
      )
      .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, renewals.map((row) => row.entity_id))))) {
      for (const row of renewals.filter((renewal) => renewal.entity_id === pair.id)) {
        found.set(row.event_id, [{ field: "expiresAt", kind: "VALUE", before: pair.before, after: pair.after }]);
      }
    }
  }
  return found;
}

type Params = HistoryParams;

const clip = (text: string): string => (text.length > 140 ? `${text.slice(0, 139)}…` : text);

/** A record whose facts a line or a story's title may show. */
export interface Subject {
  entity_type: HistoryEntityType;
  entity_id: string;
}

/**
 * The allowlisted facts of each record on a page, keyed by the record's id and
 * read from its own row. One small query per record type present on the page.
 */
export async function subjectParams(
  tx: TenantTx,
  workspaceId: string,
  subjects: readonly Subject[],
): Promise<Map<string, Params>> {
  const idsOf = (type: HistoryEntityType) => [
    ...new Set(subjects.filter((row) => row.entity_type === type).map((row) => row.entity_id)),
  ];
  const bySubject = new Map<string, Params>();

  const activityIds = idsOf("activity");
  if (activityIds.length > 0) {
    for (const row of await tx
      .select({
        id: activities.id,
        activityNumber: activities.activityNumber,
        customerName: activities.customerName,
        originName: tripEndSql("origin"),
        destinationName: tripEndSql("destination"),
      })
      .from(activities)
      // Keeps the columns inside `tripEndSql` qualified: Drizzle drops the table name on a one-table select.
      .innerJoin(workspaces, eq(workspaces.id, activities.workspaceId))
      .where(and(eq(activities.workspaceId, workspaceId), inArray(activities.id, activityIds)))) {
      bySubject.set(row.id, {
        activityNumber: row.activityNumber,
        customerName: row.customerName,
        originName: row.originName,
        destinationName: row.destinationName,
      });
    }
  }

  const legIds = idsOf("movement_leg");
  if (legIds.length > 0) {
    const origin = alias(places, "history_origin_place");
    const destination = alias(places, "history_destination_place");
    for (const row of await tx
      .select({
        id: movementLegs.id,
        originName: sql<string>`coalesce(${origin.name}, ${movementLegs.originText})`,
        destinationName: sql<string>`coalesce(${destination.name}, ${movementLegs.destinationText})`,
        distanceKm: movementLegs.distanceKm,
      })
      .from(movementLegs)
      .leftJoin(
        origin,
        and(eq(origin.workspaceId, movementLegs.workspaceId), eq(origin.id, movementLegs.originPlaceId)),
      )
      .leftJoin(
        destination,
        and(
          eq(destination.workspaceId, movementLegs.workspaceId),
          eq(destination.id, movementLegs.destinationPlaceId),
        ),
      )
      .where(and(eq(movementLegs.workspaceId, workspaceId), inArray(movementLegs.id, legIds)))) {
      bySubject.set(row.id, {
        originName: row.originName,
        destinationName: row.destinationName,
        distanceKm: row.distanceKm,
      });
    }
  }

  const readingIds = idsOf("meter_reading");
  if (readingIds.length > 0) {
    for (const row of await tx
      .select({
        id: meterReadings.id,
        readingType: meterReadings.readingType,
        value: meterReadings.value,
        source: meterReadings.source,
      })
      .from(meterReadings)
      .where(and(eq(meterReadings.workspaceId, workspaceId), inArray(meterReadings.id, readingIds)))) {
      bySubject.set(row.id, {
        readingType: row.readingType,
        value: serializeMinor(row.value),
        source: row.source,
      });
    }
  }

  const documentIds = idsOf("document");
  if (documentIds.length > 0) {
    for (const row of await tx
      .select({
        id: documents.id,
        documentTypeCode: documents.documentTypeCode,
        labelFr: categories.labelFr,
        labelEn: categories.labelEn,
        documentNumber: documents.documentNumber,
        expiresAt: documents.expiresAt,
      })
      .from(documents)
      .leftJoin(
        categories,
        and(
          eq(categories.workspaceId, documents.workspaceId),
          eq(categories.kind, "DOCUMENT_TYPE"),
          eq(categories.code, documents.documentTypeCode),
        ),
      )
      .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, documentIds)))) {
      bySubject.set(row.id, {
        documentTypeLabelFr: row.labelFr ?? row.documentTypeCode,
        documentTypeLabelEn: row.labelEn ?? row.documentTypeCode,
        documentNumber: row.documentNumber,
        expiresAt: row.expiresAt,
      });
    }
  }

  const warrantyIds = idsOf("vehicle_warranty");
  if (warrantyIds.length > 0) {
    for (const row of await tx
      .select({
        id: vehicleWarranties.id,
        supplierName: vehicleWarranties.supplierName,
        endDate: vehicleWarranties.endDate,
        kmLimit: vehicleWarranties.kmLimit,
      })
      .from(vehicleWarranties)
      .where(and(eq(vehicleWarranties.workspaceId, workspaceId), inArray(vehicleWarranties.id, warrantyIds)))) {
      bySubject.set(row.id, { supplierName: row.supplierName, endDate: row.endDate, kmLimit: row.kmLimit });
    }
  }

  const entryIds = idsOf("financial_entry");
  if (entryIds.length > 0) {
    for (const row of await tx
      .select({
        id: financialEntries.id,
        entryNumber: financialEntries.entryNumber,
        direction: financialEntries.direction,
        status: financialEntries.status,
        labelFr: categories.labelFr,
        labelEn: categories.labelEn,
      })
      .from(financialEntries)
      .innerJoin(
        categories,
        and(eq(categories.workspaceId, financialEntries.workspaceId), eq(categories.id, financialEntries.categoryId)),
      )
      .where(and(eq(financialEntries.workspaceId, workspaceId), inArray(financialEntries.id, entryIds)))) {
      bySubject.set(row.id, {
        entryNumber: row.entryNumber,
        direction: row.direction,
        categoryLabelFr: row.labelFr,
        categoryLabelEn: row.labelEn,
        status: row.status,
      });
    }
  }

  const issueIds = idsOf("operational_issue");
  if (issueIds.length > 0) {
    for (const row of await tx
      .select({
        id: operationalIssues.id,
        number: operationalIssues.number,
        description: operationalIssues.description,
        safetyCritical: operationalIssues.safetyCritical,
      })
      .from(operationalIssues)
      .where(and(eq(operationalIssues.workspaceId, workspaceId), inArray(operationalIssues.id, issueIds)))) {
      bySubject.set(row.id, {
        recordNumber: row.number,
        description: clip(row.description),
        safetyCritical: row.safetyCritical,
      });
    }
  }

  const orderIds = idsOf("work_order");
  if (orderIds.length > 0) {
    for (const row of await tx
      .select({ id: workOrders.id, number: workOrders.number, description: workOrders.description })
      .from(workOrders)
      .where(and(eq(workOrders.workspaceId, workspaceId), inArray(workOrders.id, orderIds)))) {
      bySubject.set(row.id, { recordNumber: row.number, description: clip(row.description) });
    }
  }

  const intervalIds = idsOf("asset_availability_interval");
  if (intervalIds.length > 0) {
    for (const row of await tx
      .select({ id: assetAvailabilityIntervals.id, issueDescription: operationalIssues.description })
      .from(assetAvailabilityIntervals)
      .innerJoin(
        operationalIssues,
        and(
          eq(operationalIssues.workspaceId, assetAvailabilityIntervals.workspaceId),
          eq(operationalIssues.id, assetAvailabilityIntervals.openedByIssueId),
        ),
      )
      .where(
        and(
          eq(assetAvailabilityIntervals.workspaceId, workspaceId),
          inArray(assetAvailabilityIntervals.id, intervalIds),
        ),
      )) {
      bySubject.set(row.id, { issueDescription: clip(row.issueDescription) });
    }
  }

  const noteIds = idsOf("note");
  if (noteIds.length > 0) {
    for (const row of await tx
      .select({ id: notes.id, body: notes.body })
      .from(notes)
      .where(and(eq(notes.workspaceId, workspaceId), inArray(notes.id, noteIds)))) {
      bySubject.set(row.id, { body: row.body });
    }
  }

  const movementIds = idsOf("stock_movement");
  if (movementIds.length > 0) {
    for (const row of await tx
      .select({
        id: stockMovements.id,
        itemName: inventoryItems.name,
        quantity: stockMovements.quantity,
        unit: inventoryItems.unit,
        branchName: branches.name,
      })
      .from(stockMovements)
      .innerJoin(
        inventoryItems,
        and(eq(inventoryItems.workspaceId, stockMovements.workspaceId), eq(inventoryItems.id, stockMovements.itemId)),
      )
      .innerJoin(
        stockLocations,
        and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
      )
      .innerJoin(
        branches,
        and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)),
      )
      .where(and(eq(stockMovements.workspaceId, workspaceId), inArray(stockMovements.id, movementIds)))) {
      bySubject.set(row.id, {
        itemName: row.itemName,
        quantity: Math.abs(row.quantity),
        unit: row.unit,
        // Every branch's store has the same name; the branch says which one.
        branchName: row.branchName,
      });
    }
  }

  return bySubject;
}

/** A line's facts: its record's, plus the ones only its own event knows. */
async function lineParams(
  tx: TenantTx,
  workspaceId: string,
  rows: readonly EventRow[],
): Promise<Map<string, Params>> {
  const byEvent = new Map<string, Params>();
  const bySubject = await subjectParams(tx, workspaceId, rows);

  // Files per `evidence_attached` call, counted from that call's own links.
  const attachCalls = [
    ...new Set(
      rows
        .filter((row) => row.event_type === "financial_entry.evidence_attached")
        .map((row) => row.command_id),
    ),
  ];
  const filesPerCall = new Map<string, number>();
  if (attachCalls.length > 0) {
    for (const row of await tx
      .select({
        commandId: commandSourceArtifacts.commandId,
        count: sql<number>`count(*)::int`,
      })
      .from(commandSourceArtifacts)
      .where(
        and(
          eq(commandSourceArtifacts.workspaceId, workspaceId),
          inArray(commandSourceArtifacts.commandId, attachCalls),
        ),
      )
      .groupBy(commandSourceArtifacts.commandId)) {
      filesPerCall.set(row.commandId, row.count);
    }
  }

  const assignments = await assignmentParams(
    tx,
    workspaceId,
    rows.filter((row) => row.event_type === "asset.assigned").map((row) => row.event_id),
  );
  const severities = await severityAtEvent(
    tx,
    workspaceId,
    rows.filter((row) => SEVERITY_EVENTS.has(row.event_type)).map((row) => row.event_id),
  );

  const idsOf = (type: HistoryEntityType) => rows.filter((row) => row.entity_type === type).map((row) => row.entity_id);
  const paid = await paymentParams(tx, workspaceId, idsOf("payment"));
  const payers = await payersOfEntries(tx, workspaceId, idsOf("financial_entry"));

  for (const row of rows) {
    const params: Params = { ...(bySubject.get(row.entity_id) ?? {}) };
    if (row.event_type === "financial_entry.evidence_attached") {
      params["artifactCount"] = filesPerCall.get(row.command_id) ?? 0;
    }
    const severity = severities.get(row.event_id);
    if (severity !== undefined) params["safetyCritical"] = severity;
    Object.assign(params, assignments.get(row.event_id) ?? {});
    Object.assign(params, paid.get(row.entity_id) ?? {}, payers.get(row.entity_id) ?? {});
    byEvent.set(row.event_id, params);
  }
  return byEvent;
}

/**
 * Where a trip starts or ends: its first leg's origin or its last leg's
 * destination, else the route it was planned with.
 */
function tripEndSql(end: "origin" | "destination"): SQL<string | null> {
  const [placeId, text, plannedPlaceId, plannedText, order] =
    end === "origin"
      ? [movementLegs.originPlaceId, movementLegs.originText, activities.plannedOriginPlaceId, activities.plannedOriginText, sql`asc`]
      : [movementLegs.destinationPlaceId, movementLegs.destinationText, activities.plannedDestinationPlaceId, activities.plannedDestinationText, sql`desc`];
  const placeName = (id: typeof placeId | typeof plannedPlaceId) => sql`(
    select ${places.name} from ${places}
    where ${places.workspaceId} = ${activities.workspaceId} and ${places.id} = ${id}
  )`;
  return sql<string | null>`coalesce(
    (
      select coalesce(${placeName(placeId)}, ${text}) from ${movementLegs}
      where ${movementLegs.workspaceId} = ${activities.workspaceId}
        and ${movementLegs.activityId} = ${activities.id}
      order by ${movementLegs.legNo} ${order}
      limit 1
    ),
    ${placeName(plannedPlaceId)},
    ${plannedText}
  )`;
}

/** The issue events that state a severity: the report and each change of it (#96). */
const SEVERITY_EVENTS = new Set([
  "operational_issue.reported",
  "operational_issue.severity_raised",
  "operational_issue.severity_lowered",
]);

/**
 * The safety-critical mark as each event left it. The issue row holds only the
 * current mark, and a report later marked safety-critical was not reported so:
 * the timeline shows the severity each event recorded (#96).
 */
async function severityAtEvent(
  tx: TenantTx,
  workspaceId: string,
  eventIds: readonly string[],
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  if (eventIds.length === 0) return result;
  for (const event of await tx
    .select({ id: auditEvents.id, afterState: auditEvents.afterState })
    .from(auditEvents)
    .where(and(eq(auditEvents.workspaceId, workspaceId), inArray(auditEvents.id, [...eventIds])))) {
    const after = event.afterState as Record<string, unknown> | null;
    const value = after?.["safetyCritical"];
    if (typeof value === "boolean") result.set(event.id, value);
  }
  return result;
}

const uuidOrNull = (value: unknown): string | null =>
  typeof value === "string" && z.uuid().safeParse(value).success ? value : null;

/**
 * Who held the vehicle and where it stood, before and after each assignment.
 * The snapshots are read for two id keys only, and every id resolves through a
 * join scoped to this workspace — a stray id names nothing.
 */
async function assignmentParams(
  tx: TenantTx,
  workspaceId: string,
  eventIds: readonly string[],
): Promise<Map<string, Params>> {
  const result = new Map<string, Params>();
  if (eventIds.length === 0) return result;
  const events = await tx
    .select({ id: auditEvents.id, beforeState: auditEvents.beforeState, afterState: auditEvents.afterState })
    .from(auditEvents)
    .where(and(eq(auditEvents.workspaceId, workspaceId), inArray(auditEvents.id, [...eventIds])));

  const pick = (state: unknown, key: string): string | null =>
    state !== null && typeof state === "object" && !Array.isArray(state)
      ? uuidOrNull((state as Record<string, unknown>)[key])
      : null;
  const moves = events.map((event) => ({
    id: event.id,
    custodian: pick(event.afterState, "custodianMembershipId"),
    previousCustodian: pick(event.beforeState, "custodianMembershipId"),
    branch: pick(event.afterState, "branchId"),
    previousBranch: pick(event.beforeState, "branchId"),
  }));

  const membershipIds = [
    ...new Set(moves.flatMap((move) => [move.custodian, move.previousCustodian]).filter((id) => id !== null)),
  ];
  const names = new Map<string, string>();
  if (membershipIds.length > 0) {
    for (const row of await tx
      .select({ id: memberships.id, displayName: principals.displayName })
      .from(memberships)
      .innerJoin(principals, eq(principals.id, memberships.principalId))
      .where(and(eq(memberships.workspaceId, workspaceId), inArray(memberships.id, membershipIds)))) {
      names.set(row.id, row.displayName);
    }
  }
  const branchIds = [
    ...new Set(moves.flatMap((move) => [move.branch, move.previousBranch]).filter((id) => id !== null)),
  ];
  const codes = new Map<string, string>();
  if (branchIds.length > 0) {
    for (const row of await tx
      .select({ id: branches.id, code: branches.code })
      .from(branches)
      .where(and(eq(branches.workspaceId, workspaceId), inArray(branches.id, branchIds)))) {
      codes.set(row.id, row.code);
    }
  }

  const lookup = (map: Map<string, string>, id: string | null) => (id === null ? null : (map.get(id) ?? null));
  for (const move of moves) {
    result.set(move.id, {
      custodianDisplayName: lookup(names, move.custodian),
      previousCustodianDisplayName: lookup(names, move.previousCustodian),
      branchCode: lookup(codes, move.branch),
      previousBranchCode: lookup(codes, move.previousBranch),
    });
  }
  return result;
}
