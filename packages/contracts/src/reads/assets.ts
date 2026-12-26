import { z } from "zod";
import { REGISTRATION_NUMBER_MAX_LENGTH } from "../commands/asset-identity.js";
import { activityCompleteness, activityStatus } from "./activities.js";
import { historyActor } from "./history.js";
import { listResponse } from "./list.js";
import { issueStatus, maintenanceRecordNumber, workOrderStatus } from "./maintenance.js";
import { overviewNoticeSchema } from "./overview-notice.js";

export const assetLifecycleStatuses = [
  "REGISTERED",
  "IN_SERVICE",
  "UNDER_MAINTENANCE",
  "SOLD",
  "RETIRED",
  "WRITTEN_OFF",
] as const;

export const assetLifecycleStatus = z.enum(assetLifecycleStatuses);

/**
 * The lifecycle statuses that need attention. The summary's `attention` bucket
 * and the list's `attention=true` filter count these plus, while MAINTENANCE is
 * on, grounded vehicles (an open availability interval), because availability
 * is not a lifecycle status.
 */
export const assetAttentionStatuses = [
  "UNDER_MAINTENANCE",
  "RETIRED",
  "WRITTEN_OFF",
] as const satisfies readonly (typeof assetLifecycleStatuses)[number][];

/** Fields `/v1/assets` may be sorted by; `sort` outside this set is rejected. */
export const assetListSortFields = ["assetCode"] as const;

export const assetListItem = z.object({
  id: z.uuid(),
  assetCode: z.string(),
  registrationNumber: z.string().nullable(),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  lifecycleStatus: assetLifecycleStatus,
  /** Off the road today: an open availability interval. Always false while MAINTENANCE is off. */
  grounded: z.boolean(),
  rowVersion: z.number(),
  category: z.object({
    code: z.string(),
    labelFr: z.string(),
    labelEn: z.string(),
  }),
  branch: z.object({
    code: z.string(),
    name: z.string(),
  }),
  /** The reader is this vehicle's assigned driver. Absent for everyone else. */
  mine: z.literal(true).optional(),
});

/** `items`, the default key — the legacy `entries` escape hatch is finance-only. */
export const assetListResponse = listResponse(assetListItem);

/**
 * Fleet counts aggregated in SQL over the caller's workspace and branch scope,
 * not over the rows a client happens to have paged in. `total` counts every
 * lifecycle status; `inService` equals what `status=IN_SERVICE` lists and
 * `attention` what `attention=true` lists: each vehicle once if its status is
 * in `assetAttentionStatuses` or, while MAINTENANCE is on, it is grounded.
 */
export const assetSummary = z.object({
  total: z.number().int().nonnegative(),
  inService: z.number().int().nonnegative(),
  attention: z.number().int().nonnegative(),
});

/** Days without a trip after which an available vehicle counts as idle (dashboards.html#trucks). */
export const ASSET_IDLE_DAYS = 5;

/**
 * The Trucks Overview's availability filters, shared by `/v1/assets` and
 * `/v1/assets/overview` so a tile and the list it opens count the same
 * vehicles. CAN_DRIVE: IN_SERVICE and, while Maintenance is on, not grounded.
 * GROUNDED: an open availability interval (Maintenance on only). IDLE: can
 * drive, no trip open, and no trip started or ended in the last
 * ASSET_IDLE_DAYS days (Trips on only).
 */
export const ASSET_AVAILABILITY_FILTERS = ["CAN_DRIVE", "GROUNDED", "IDLE"] as const;
export type AssetAvailabilityFilter = (typeof ASSET_AVAILABILITY_FILTERS)[number];

/**
 * `GET /v1/assets/overview` (#665): can the fleet work? Counted in SQL over
 * the caller's branch scope, narrowed by `branchId` like the list. `total` is
 * every vehicle not disposed (SOLD, RETIRED, WRITTEN_OFF). `grounded` is null
 * while Maintenance is off and `idle` while Trips is off: not counted, never
 * zero. Built inside a pure call: the web reads it by its type only.
 */
export const assetOverviewQuery = /* @__PURE__ */ (() => z.object({ branchId: z.uuid().optional() }))();

export const assetOverview = /* @__PURE__ */ (() =>
  z.object({
    total: z.number().int().nonnegative(),
    /**
     * Of `total`, in service and not grounded. The fleet's one can-drive count:
     * the Dashboard tile and the Trucks Overview both show it (#699).
     */
    canDrive: z.number().int().nonnegative(),
    grounded: z
      .object({
        count: z.number().int().nonnegative(),
        /** Grounded longest; null when none is. */
        first: z.object({ assetId: z.uuid(), assetCode: z.string(), since: z.iso.datetime() }).nullable(),
      })
      .nullable(),
    idle: z
      .object({
        count: z.number().int().nonnegative(),
        days: z.number().int().positive(),
        /** Idle longest: no trip ever first, then the oldest last trip. Null when none is idle. */
        first: z
          .object({ assetId: z.uuid(), assetCode: z.string(), lastTripAt: z.iso.datetime().nullable() })
          .nullable(),
      })
      .nullable(),
    /** When the Trucks Overview's summary notice shows (#667). */
    notice: overviewNoticeSchema(),
  }))();

export type AssetOverviewQuery = z.infer<typeof assetOverviewQuery>;
export type AssetOverview = z.infer<typeof assetOverview>;

/** `/v1/assets/codes`: one vehicle, one branch, or everything the caller reaches. */
export const assetCodesQuery = /* @__PURE__ */ (() => z.object({
  assetId: z.uuid().optional(),
  branchId: z.uuid().optional(),
}))();

/**
 * What a vehicle's printed code holds (#768). Vehicles that left the fleet
 * have none.
 */
export const assetCodes = /* @__PURE__ */ (() => z.object({
  /** Null while the server has no public address: a code printed then would open nothing. */
  codes: z
    .array(
      z.object({
        id: z.uuid(),
        assetCode: z.string(),
        registrationNumber: z.string().nullable(),
        address: z.url(),
      }),
    )
    .nullable(),
}))();
export type AssetCodesQuery = z.infer<typeof assetCodesQuery>;
export type AssetCodes = z.infer<typeof assetCodes>;
export type AssetCode = NonNullable<AssetCodes["codes"]>[number];

/** `/v1/assets/lookup`: what someone typed off a vehicle, its number or its plate. */
export const assetLookupQuery = /* @__PURE__ */ (() => z.object({
  number: z.string().trim().min(1).max(REGISTRATION_NUMBER_MAX_LENGTH),
}))();

/**
 * The vehicles that number names exactly, never the ones that contain it. More
 * than one is possible: older plates were never checked for doubles.
 */
export const assetLookup = /* @__PURE__ */ (() => z.object({
  vehicles: z.array(
    z.object({
      id: z.uuid(),
      assetCode: z.string(),
      registrationNumber: z.string().nullable(),
    }),
  ),
}))();
export type AssetLookup = z.infer<typeof assetLookup>;

/** One expense category's signed total for the asset. */
export const assetExpenseCategoryTotal = z.object({
  code: z.string(),
  labelFr: z.string(),
  labelEn: z.string(),
  totalMinor: z.number().int(),
});

/**
 * Lifetime profitability of one asset, summed from SIGNED postings so a
 * reversal subtracts rather than appearing as a second charge (§3.4).
 * `netMinor` is revenue minus expense — negative means the asset lost money.
 */
export const assetFinancialSummary = z.object({
  currency: z.string().length(3),
  revenueMinor: z.number().int(),
  expenseMinor: z.number().int(),
  netMinor: z.number().int(),
  expenseByCategory: z.array(assetExpenseCategoryTotal),
});

/** The activity fields the asset page shows; the full shape lives on the activity detail read. */
export const assetRecentActivity = z.object({
  id: z.uuid(),
  activityNumber: z.string(),
  activityType: z.object({
    code: z.string(),
    labelFr: z.string(),
    labelEn: z.string(),
  }),
  status: activityStatus,
  completeness: activityCompleteness.nullable(),
  customerName: z.string().nullable(),
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
});

export const METER_READING_TYPES = ["ODOMETER", "HOURS"] as const;
export const meterReadingType = z.enum(METER_READING_TYPES);

export const METER_READING_SOURCES = [
  "ACTIVITY_START",
  "ACTIVITY_END",
  "SUBSTITUTION",
  "MANUAL",
  "WORK_ORDER",
] as const;
export const meterReadingSource = z.enum(METER_READING_SOURCES);

/**
 * The workspace member answerable for the vehicle. A member, not a Person: the
 * custodian is who the office calls, and a driver without a login cannot hold
 * the role. No phone and no role — neither is part of the custody model.
 */
export const assetCustodian = z.object({
  membershipId: z.uuid(),
  displayName: z.string(),
  /** False once the membership is deactivated; the asset still names them. */
  active: z.boolean(),
  /** When the custody last changed to this member; null if no assignment event names it. */
  since: z.iso.datetime().nullable(),
});

/** A work order answering the grounding signalement, with its makers for the client's lock reasons. */
export const availabilityWorkOrder = z.object({
  id: z.uuid(),
  number: maintenanceRecordNumber,
  status: workOrderStatus,
  rowVersion: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  createdBy: historyActor,
  /** Who declared the work complete (COMPLETION_SUBMITTED or COMPLETED); null before that. */
  completedBy: historyActor.nullable(),
  /** COMPLETED, and somebody found since that it repaired nothing: it no longer allows a release. */
  sentBack: z.boolean(),
});

/**
 * Whether the vehicle may be used, which is not its lifecycle status. Read from
 * the availability intervals, so only the MAINTENANCE module can say it:
 * with the module off the answer is NOT_ASSESSED, never a silent AVAILABLE.
 */
export const assetAvailability = z.discriminatedUnion("state", [
  z.object({ state: z.literal("NOT_ASSESSED") }),
  z.object({
    state: z.literal("AVAILABLE"),
    /** When the last grounding ended; null if the vehicle was never grounded. */
    since: z.iso.datetime().nullable(),
  }),
  z.object({
    state: z.literal("GROUNDED"),
    since: z.iso.datetime(),
    intervalId: z.uuid(),
    intervalRowVersion: z.number().int().positive(),
    issue: z.object({
      id: z.uuid(),
      number: maintenanceRecordNumber,
      description: z.string(),
      safetyCritical: z.boolean(),
      category: z.string().nullable(),
      status: issueStatus,
      rowVersion: z.number().int().positive(),
      reportedAt: z.iso.datetime(),
      reportedBy: historyActor,
      /** Who is on it (take-issue); null while nobody is. */
      takenBy: historyActor.nullable(),
      takenAt: z.iso.datetime().nullable(),
      /** Who resolved or dismissed the signalement; null while it is OPEN. */
      closedBy: historyActor.nullable(),
    }),
    /** Work orders on the grounding signalement, newest first. */
    workOrders: z.array(availabilityWorkOrder),
    /**
     * Every other OPEN safety-critical signalement on the vehicle: while one
     * is listed, release-asset-to-service refuses (SAFETY_ISSUE_OPEN). The
     * server computes both from one query, so the lock and the refusal agree.
     */
    otherOpenSafetyIssues: z.array(
      z.object({ id: z.uuid(), number: maintenanceRecordNumber, description: z.string() }),
    ),
  }),
]);

/** The newest current reading: ODOMETER when the vehicle has one, else HOURS. */
export const assetLastReading = z.object({
  id: z.uuid(),
  readingType: meterReadingType,
  value: z.number().int().nonnegative(),
  observedAt: z.iso.datetime(),
  /** The company day alone, when the reading came from a customer's file: no time was written there. */
  observedOn: z.iso.date().nullable(),
  source: meterReadingSource,
  activityId: z.uuid().nullable(),
  recordedBy: historyActor,
});

export const assetDetail = assetListItem.omit({ grounded: true, mine: true }).extend({
  branchId: z.uuid(),
  /** The reader is its assigned driver, or on the road with it now: they may say a repair is not fixed. */
  drivenByYou: z.literal(true).optional(),
  assetClassCode: z.string(),
  templateCode: z.enum(["TRUCKING", "PASSENGER_TRANSPORT"]),
  templateVersion: z.number().int().positive(),
  chassisNumber: z.string().nullable(),
  modelYear: z.number().int().nullable(),
  /** From the workspace's FUEL_TYPE list; still named when that row was turned off since (#766). */
  fuelType: z.object({ code: z.string(), labelFr: z.string(), labelEn: z.string() }).nullable(),
  /** What the tanks hold together, in litres; null when nobody recorded it. */
  tankLitres: z.number().int().positive().nullable(),
  acquisitionDate: z.iso.date().nullable(),
  /** The purchase price. Null when unknown, and for whoever may not read `finance` below (#121). */
  acquisitionAmountMinor: z.number().int().nullable(),
  currency: z.string().length(3),
  commissionedAt: z.iso.datetime().nullable(),
  customValues: z.record(z.string(), z.unknown()),
  /**
   * Absent outside LEDGER_READER_ROLES or with FINANCE off: the counter reads
   * entries, the workshop its work-order costs, a driver their own entries,
   * never the vehicle's totals.
   */
  finance: assetFinancialSummary.optional(),
  recentActivities: z.array(assetRecentActivity),
  custodian: assetCustodian.nullable(),
  availability: assetAvailability,
  /** Null with ACTIVITIES disabled — readings belong to that module. */
  lastReading: assetLastReading.nullable(),
});

export type AssetLifecycleStatus = z.infer<typeof assetLifecycleStatus>;
export type AssetListSortField = (typeof assetListSortFields)[number];
export type AssetListItem = z.infer<typeof assetListItem>;
export type AssetListResponse = z.infer<typeof assetListResponse>;
export type AssetSummary = z.infer<typeof assetSummary>;
export type AssetExpenseCategoryTotal = z.infer<typeof assetExpenseCategoryTotal>;
export type AssetFinancialSummary = z.infer<typeof assetFinancialSummary>;
export type AssetRecentActivity = z.infer<typeof assetRecentActivity>;
export type MeterReadingType = z.infer<typeof meterReadingType>;
export type MeterReadingSource = z.infer<typeof meterReadingSource>;
export type AssetCustodian = z.infer<typeof assetCustodian>;
export type AvailabilityWorkOrder = z.infer<typeof availabilityWorkOrder>;
export type AssetAvailability = z.infer<typeof assetAvailability>;
export type AssetLastReading = z.infer<typeof assetLastReading>;
export type AssetDetail = z.infer<typeof assetDetail>;
