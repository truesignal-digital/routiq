import { and, asc, eq, isNull } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { meterReadings } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { workspaceTimezone } from "../reads/workspace-day.js";

export interface Odometer {
  id: string;
  day: string;
  value: number;
}

/** The odometer readings that count today, by vehicle, oldest first. */
export type Odometers = ReadonlyMap<string, readonly Odometer[]>;

export const ODOMETER_NAMES = [
  "Kilométrage", "Km", "Compteur", "Km compteur", "Kilométrage compteur", "Kilométrage actuel", "Index", "Index km", "Relevé", "Odometer", "Mileage",
  "Odometer reading", "Reading",
];

export async function loadOdometers(tx: TenantTx, auth: AuthContext): Promise<Odometers> {
  const timezone = await workspaceTimezone(tx, auth.workspaceId);
  const rows = await tx
    .select({ id: meterReadings.id, assetId: meterReadings.assetId, value: meterReadings.value, observedAt: meterReadings.observedAt })
    .from(meterReadings)
    .where(and(eq(meterReadings.workspaceId, auth.workspaceId), eq(meterReadings.readingType, "ODOMETER"), isNull(meterReadings.supersededById)))
    .orderBy(asc(meterReadings.observedAt), asc(meterReadings.createdAt));
  const readings = new Map<string, Odometer[]>();
  for (const { id, assetId, value, observedAt } of rows) {
    const own = readings.get(assetId) ?? [];
    own.push({ id, day: currentBusinessDate(observedAt, timezone), value: Number(value) });
    readings.set(assetId, own);
  }
  return readings;
}

/**
 * A distance that goes down makes the kilometres driven unknown. Said here, and never a reason to refuse the reading.
 * A file has no hour, so nothing says which of two readings of one day came first.
 */
export function readingAgainst(known: readonly Odometer[], day: string, value: number): Odometer | undefined {
  return known.find((reading) => reading.day === day || (reading.day < day ? reading.value > value : reading.value < value));
}
