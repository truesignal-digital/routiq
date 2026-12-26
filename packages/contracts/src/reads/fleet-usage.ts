import { z } from "zod";
import { moneyMinor } from "../envelope.js";
import { monthCode } from "./finance.js";
import { OVERVIEW_RANGES } from "./finance-overview.js";

/**
 * Km and daily status (#668, dashboards.html#trucks, #money, #data): what each
 * vehicle drove and did, and what a km cost. Counted by the server inside the
 * caller's branch scope, never invented: a vehicle whose km is not known is
 * said to be, and is left out of every per-km figure.
 *
 * Km of a trip (`TRIP_KM_RULE`): the km its legs record. A trip whose legs
 * record none uses its odometer instead, the end reading of the vehicle's
 * segment less its start reading. The two are never added. A trip with
 * neither has no km.
 *
 * A vehicle's km for a period (`VEHICLE_KM_RULE`, Known Km in CONTEXT.md,
 * #755) come from its odometer readings first, whatever recorded them: the
 * latest live reading at or before the period's end less the latest one
 * before its start (or the first one inside it when there is none before).
 * Superseded readings never count. A reading lower than the one before it
 * makes the period's km not known. With fewer than two readings, the km of
 * the closed trips that ended in the period and that it carried, by TRIP_KM_RULE; a trip
 * without km then makes them not known. The two are never added. A vehicle
 * with neither drove 0 known km.
 */
export const VEHICLE_KM_RULE = "READINGS_THEN_TRIPS" as const;
/** Where a vehicle's km for a period came from (VEHICLE_KM_RULE). */
export const VEHICLE_KM_SOURCES = ["READINGS", "TRIPS"] as const;

/** Km of a trip; see VEHICLE_KM_RULE for a vehicle's km over a period. */
export const TRIP_KM_RULE = "LEGS_THEN_ODOMETER" as const;

/**
 * A vehicle's day, judged in the workspace's time zone, the first fact that
 * holds:
 * - GROUNDED: under an availability interval (a safety problem grounded it).
 * - ON_TRIP: it carried a started trip (PRIMARY or SUBSTITUTE segment).
 * - WORKSHOP: a repair in progress: under a work order that was approved
 *   (APPROVED, COMPLETION_SUBMITTED or COMPLETED), from its creation until its
 *   completion was recorded. Orders still waiting approval, rejected or
 *   cancelled hold no day. It never says where the vehicle was, so a trip on
 *   the same day wins.
 * - AVAILABLE: none of these, on a day ROUTIQ could have recorded a trip.
 * - NOT_RECORDED: nothing can tell. Before the vehicle was commissioned (or,
 *   with no commissioning date on file, added), every day of one never
 *   commissioned, and every day without a fact while Trips is off.
 * The Maintenance facts count only while Maintenance is on. The last board day
 * is today and says what is true now: an interval or a work order already
 * ended today no longer counts in it.
 */
export const DAILY_STATUSES = ["GROUNDED", "ON_TRIP", "WORKSHOP", "AVAILABLE", "NOT_RECORDED"] as const;
export type DailyStatus = (typeof DAILY_STATUSES)[number];

/** Days the fleet board draws, today last; "on the road %" compares them with the same number before. */
export const FLEET_BOARD_DAYS = 30;

/** A trip still open after this many days with no arrival is one nobody ended, not a truck on the road. */
export const FORGOTTEN_TRIP_DAYS = 30;

/** Months of days off the road, the current (partial) month last. */
export const OFF_ROAD_MONTHS = 12;

/** A vehicle whose fuel per km is more than this share above the fleet median is a To do row. */
export const FUEL_OUTLIER_PERCENT = 20;

/** At most this many routes, by km driven. */
export const FLEET_USAGE_ROUTE_LIMIT = 12;

// Every schema is built inside a pure call: the web reads these shapes by
// their types only, and a bundler keeps every argument of a top-level zod
// call, so written flat they would ship in the first load unused.

/**
 * `GET /v1/assets/usage`. The range picks the km and money window, as on the
 * money Overview; the board always shows the last FLEET_BOARD_DAYS days.
 * `branchId` narrows inside the caller's branch scope, never widens it.
 */
export const fleetUsageQuery = /* @__PURE__ */ (() =>
  z.object({
    range: z.enum(OVERVIEW_RANGES).default("THIS_MONTH"),
    branchId: z.uuid().optional(),
  }))();
export type FleetUsageQuery = z.infer<typeof fleetUsageQuery>;

export const fleetUsageResponse = /* @__PURE__ */ (() => {
  const count = z.number().int().nonnegative();
  const window = z.object({ from: z.iso.date(), to: z.iso.date() });

  /** Km for one window, by VEHICLE_KM_RULE. */
  const vehicleKm = z.object({
    /** The vehicle's km over the window, by VEHICLE_KM_RULE; 0 when not known. */
    km: count,
    /** `km` is the vehicle's whole km: from its readings, or every trip it carried has km. */
    known: z.boolean(),
    /** Where `km` came from; null when neither readings nor trips gave any (0 km). */
    source: z.enum(VEHICLE_KM_SOURCES).nullable(),
    /** A reading in the window is lower than the one before it: the km are not known. */
    readingDecreased: z.boolean(),
    tripsClosed: count,
    /** Trips whose km came from the odometer because their legs record none (TRIPS source only). */
    tripsFromOdometer: count,
    /** Trips with neither: what `km` leaves out (TRIPS source only; readings leave nothing out). */
    tripsWithoutKm: count,
  });

  /**
   * Money recorded on the vehicle in the period (posted, workspace currency,
   * the money Overview's own lines) and its cost per km. A per-km figure is
   * null when the km are not known, are zero, or nothing was recorded: it is
   * never 0 for "no expense on file".
   */
  const vehicleMoney = z.object({
    expenseMinor: moneyMinor,
    /** Of `expenseMinor`, the lines in the FUEL category. */
    fuelExpenseMinor: moneyMinor,
    costPerKmMinor: moneyMinor.nullable(),
    fuelPerKmMinor: moneyMinor.nullable(),
    /** Whole percent above the fleet median fuel per km; null when not above it or not known. */
    fuelAboveMedianPercent: z.number().int().positive().nullable(),
    /**
     * Litres per 100 km in the period, to one decimal (#766). Null, "Not
     * known", unless the vehicle's km are known, every fuel expense counted in
     * `fuelExpenseMinor` says its litres and names this vehicle alone, and no
     * other fuel expense of the period waits for approval.
     */
    litresPer100Km: z.number().nonnegative().nullable(),
  });

  const onTheRoad = z.object({
    /** Vehicle-days ON_TRIP. */
    tripDays: count,
    /** Vehicle-days with a status other than NOT_RECORDED: the share's base. */
    recordedDays: count,
    /** Vehicle-days NOT_RECORDED or on a forgotten trip (FORGOTTEN_TRIP_DAYS), left out of the share. */
    notRecordedDays: count,
  });

  const fleetKm = z.object({
    /** Vehicles listed (the fleet), and those whose km are known. */
    vehicles: count,
    knownVehicles: count,
    /** Sum of `km` over the vehicles whose km are known. */
    knownKm: count,
  });

  const loadKm = z.object({
    /** Km of legs recorded EMPTY. */
    emptyKm: count,
    /** Km of legs recorded LADEN or PARTIAL. */
    loadedKm: count,
    /** Km of legs that record a distance but no load: left out of the share. */
    unknownLoadKm: count,
  });

  return z
    .object({
      range: z.enum(OVERVIEW_RANGES),
      branchId: z.uuid().nullable(),
      /** Today in the workspace time zone: the board's last day. */
      businessDate: z.iso.date(),
      /** The km and money window, and the one it is compared with (the money Overview's windows). */
      period: window,
      comparison: window,
      kmRule: z.literal(TRIP_KM_RULE),
      /** How each vehicle's km for a window are counted (#755). */
      vehicleKmRule: z.literal(VEHICLE_KM_RULE),
      /** The board's days, oldest first, today last. */
      boardDays: z.array(z.iso.date()).length(FLEET_BOARD_DAYS),
      /**
       * Every active vehicle of the caller's branches (narrowed by
       * `branchId`), by code.
       */
      vehicles: z.array(
        z.object({
          assetId: z.uuid(),
          assetCode: z.string(),
          registrationNumber: z.string().nullable(),
          branchId: z.uuid(),
          /** One status per board day, oldest first. */
          days: z.array(z.enum(DAILY_STATUSES)).length(FLEET_BOARD_DAYS),
          period: vehicleKm.nullable(),
          comparison: vehicleKm.nullable(),
          /** Null for a role that does not read vehicle money, or with Money off. */
          money: vehicleMoney.nullable(),
        }),
      ),
      /** Known Km over the fleet; readings give km with Trips off too (#755). Never null since #755. */
      km: z.object({ period: fleetKm, comparison: fleetKm }).nullable(),
      /** The board's days and the same number of days before them. */
      onTheRoad: z.object({ last: onTheRoad, previous: onTheRoad }),
      /** Open trips past FORGOTTEN_TRIP_DAYS that a listed vehicle carries; `first` is the oldest. */
      forgottenTrips: z.object({
        count,
        first: z
          .object({
            /** Null when the caller may not read this trip. */
            activityId: z.uuid().nullable(),
            assetCode: z.string(),
            since: z.iso.date(),
          })
          .nullable(),
      }),
      /**
       * Vehicle-days GROUNDED per month, oldest first, the current month
       * (partial) last. Null when Maintenance is off.
       */
      offRoadByMonth: z
        .array(
          z.object({
            periodCode: monthCode,
            days: count,
            /** Whose days they are, most days first; each is one of `vehicles`. */
            vehicles: z.array(z.object({ assetId: z.uuid(), days: count })),
            /** The current month, counted to today. */
            partial: z.boolean(),
          }),
        )
        .length(OFF_ROAD_MONTHS)
        .nullable(),
      /**
       * Fleet cost per km and the medians. Null for a role that does not read
       * vehicle money, or with Money or Trips off.
       */
      money: z
        .object({
          currency: z.string().length(3),
          /**
           * Σ expenses ÷ Σ km over the vehicles whose cost per km is known; the
           * vehicles left out are not in either sum.
           */
          period: z.object({
            costPerKmMinor: moneyMinor.nullable(),
            expenseMinor: moneyMinor,
            km: count,
            vehicles: count,
          }),
          comparison: z.object({
            costPerKmMinor: moneyMinor.nullable(),
            expenseMinor: moneyMinor,
            km: count,
            vehicles: count,
          }),
          /** Medians over the vehicles whose figure is known; null with none. */
          costPerKmMedianMinor: moneyMinor.nullable(),
          fuelPerKmMedianMinor: moneyMinor.nullable(),
        })
        .nullable(),
      /**
       * Closed trips that ended in the period (the arrival recorded, else the
       * day they were closed) that the caller may read. Null when Trips
       * is off.
       */
      trips: z
        .object({
          period: loadKm,
          comparison: loadKm,
          /**
           * By route, the trip's first leg from its origin to its destination,
           * either way round; km are every leg of the trip (TRIP_KM_RULE), empty
           * returns included. Most km first, at most FLEET_USAGE_ROUTE_LIMIT.
           */
          routes: z
            .array(
              z.object({
                key: z.string(),
                /** The two ends, alphabetically. */
                from: z.string(),
                to: z.string(),
                trips: count,
                /** Trips with km; only these count in `km` and `revenueMinor`. */
                tripsWithKm: count,
                km: count,
                /** Posted revenue on those trips; null without vehicle money. */
                revenueMinor: moneyMinor.nullable(),
                revenuePerKmMinor: moneyMinor.nullable(),
              }),
            )
            .max(FLEET_USAGE_ROUTE_LIMIT),
          /** Routes past the limit, and closed trips with no leg (no route). */
          otherRoutes: count,
          tripsWithoutRoute: count,
        })
        .nullable(),
    })
    .superRefine((body, ctx) => {
      // Money is all or nothing, so no section can leak it to a role that
      // does not read vehicle money.
      const vehicleMoney = body.vehicles.some((vehicle) => vehicle.money !== null);
      const routeMoney = body.trips?.routes.some((route) => route.revenueMinor !== null || route.revenuePerKmMinor !== null) ?? false;
      if (body.money === null && (vehicleMoney || routeMoney)) {
        ctx.addIssue({ code: "custom", message: "money-derived values need the money section" });
      }
      if (body.money !== null && body.vehicles.some((vehicle) => vehicle.money === null)) {
        ctx.addIssue({ code: "custom", message: "every vehicle carries its money when money is shown" });
      }
    });
})();

export type FleetUsageResponse = z.infer<typeof fleetUsageResponse>;
export type FleetUsageVehicle = FleetUsageResponse["vehicles"][number];
export type FleetUsageVehicleKm = NonNullable<FleetUsageVehicle["period"]>;
export type FleetUsageVehicleMoney = NonNullable<FleetUsageVehicle["money"]>;
export type FleetUsageOnTheRoad = FleetUsageResponse["onTheRoad"]["last"];
export type FleetUsageRoute = NonNullable<FleetUsageResponse["trips"]>["routes"][number];
