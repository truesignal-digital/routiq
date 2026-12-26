import { and, asc, desc, eq, gte, inArray, isNull, lt, type SQL } from "drizzle-orm";
import { meterReadings } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { tripKm } from "./trip-km.js";

/**
 * A vehicle's Known Km for a window (CONTEXT.md "Known Km", ADR-0014, #755).
 *
 * - From its odometer readings first, whatever recorded them (a trip, a fuel
 *   entry, the workshop, a problem report, a reading on its own): the latest
 *   live reading at or before the window's end less the latest one before its
 *   start, or the first one inside it when there is none before. Superseded
 *   readings never count.
 * - A reading lower than the one before it in that run makes the km not
 *   known for the window: never negative km, and no fallback that would hide
 *   the discrepancy.
 * - With fewer than two readings, the km of the closed trips that ended in the window
 *   that it carried (TRIP_KM_RULE), as before.
 * - The two are never added: the same distance is never counted twice.
 */
export interface VehicleKm {
  km: number;
  known: boolean;
  /** Where `km` came from: READINGS, TRIPS, or null when neither gave any (0 km). */
  source: "READINGS" | "TRIPS" | null;
  /** A reading in the window is lower than the one before it: the km are not known. */
  readingDecreased: boolean;
  tripsClosed: number;
  tripsFromOdometer: number;
  tripsWithoutKm: number;
}

export const NO_KM: VehicleKm = {
  km: 0,
  known: true,
  source: null,
  readingDecreased: false,
  tripsClosed: 0,
  tripsFromOdometer: 0,
  tripsWithoutKm: 0,
};

/** A window as instants: `from` inclusive, `to` exclusive. */
export interface InstantWindow {
  from: SQL;
  to: SQL;
}

type ReadingKm = { km: number; decreased: false } | { km: null; decreased: true };

/**
 * Each vehicle's km from its live odometer readings over the window; a
 * vehicle with fewer than two readings to compare is absent from the map.
 */
export async function readingKm(
  tx: TenantTx,
  workspaceId: string,
  vehicleIds: readonly string[],
  window: InstantWindow,
): Promise<Map<string, ReadingKm>> {
  const result = new Map<string, ReadingKm>();
  if (vehicleIds.length === 0) return result;
  const live = [
    eq(meterReadings.workspaceId, workspaceId),
    inArray(meterReadings.assetId, [...vehicleIds]),
    eq(meterReadings.readingType, "ODOMETER"),
    isNull(meterReadings.supersededById),
  ];

  // The latest live reading before the window, per vehicle: where its km start.
  const before = await tx
    .selectDistinctOn([meterReadings.assetId], { assetId: meterReadings.assetId, value: meterReadings.value })
    .from(meterReadings)
    .where(and(...live, lt(meterReadings.observedAt, window.from)))
    .orderBy(
      meterReadings.assetId,
      desc(meterReadings.observedAt),
      desc(meterReadings.createdAt),
      desc(meterReadings.id),
    );
  const inside = await tx
    .select({ assetId: meterReadings.assetId, value: meterReadings.value })
    .from(meterReadings)
    .where(and(...live, gte(meterReadings.observedAt, window.from), lt(meterReadings.observedAt, window.to)))
    .orderBy(asc(meterReadings.observedAt), asc(meterReadings.createdAt), asc(meterReadings.id));

  const runs = new Map<string, bigint[]>();
  for (const row of before) runs.set(row.assetId, [row.value]);
  for (const row of inside) runs.set(row.assetId, [...(runs.get(row.assetId) ?? []), row.value]);

  for (const [assetId, values] of runs) {
    if (values.length < 2) continue;
    const decreased = values.some((value, index) => index > 0 && value < values[index - 1]!);
    result.set(
      assetId,
      decreased ? { km: null, decreased: true } : { km: Number(values.at(-1)! - values[0]!), decreased: false },
    );
  }
  return result;
}

/**
 * Each listed vehicle's Known Km over the window: readings first, else the
 * trips closed in it (`trips`, a condition on `activities`; null while Trips
 * is off). Every listed vehicle has an entry.
 */
export async function vehicleKm(
  tx: TenantTx,
  workspaceId: string,
  vehicleIds: readonly string[],
  window: InstantWindow,
  trips: SQL | null,
): Promise<Map<string, VehicleKm>> {
  const byVehicle = new Map<string, VehicleKm>(vehicleIds.map((id) => [id, { ...NO_KM }]));
  if (trips !== null) {
    for (const carried of (await tripKm(tx, workspaceId, trips)).carried) {
      const sums = byVehicle.get(carried.assetId);
      if (sums === undefined) continue;
      sums.tripsClosed += 1;
      if (carried.km === null) {
        sums.tripsWithoutKm += 1;
        sums.known = false;
      } else {
        sums.km += carried.km;
        sums.source = "TRIPS";
        if (carried.source === "ODOMETER") sums.tripsFromOdometer += 1;
      }
    }
  }

  for (const [assetId, fromReadings] of await readingKm(tx, workspaceId, vehicleIds, window)) {
    const sums = byVehicle.get(assetId);
    if (sums === undefined) continue;
    // The readings stand for the whole window: a trip without km leaves nothing out.
    sums.source = "READINGS";
    sums.tripsFromOdometer = 0;
    sums.tripsWithoutKm = 0;
    if (fromReadings.decreased) {
      sums.km = 0;
      sums.known = false;
      sums.readingDecreased = true;
    } else {
      sums.km = fromReadings.km;
      sums.known = true;
    }
  }
  return byVehicle;
}
