import type { ModuleCode, Role } from "@routiq/contracts";

/** The meters a vehicle can carry: kilometres driven, or hours run. */
export const READING_TYPES = ["ODOMETER", "HOURS"] as const;

const READING_RECORDERS: readonly Role[] = ["DIRECTOR", "ADMIN", "TECHNICIAN", "DRIVER"];

/**
 * A meter reading, on its own or with a fuel, workshop or problem form. The
 * workshop reads the odometer when a truck comes in, so TECHNICIAN may record
 * one although it records no trips. Readings are the vehicle's own (#755):
 * the Vehicles module gates them, not Trips.
 */
export function canRecordReadings(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  if (!(enabledModules?.includes("ASSETS") ?? false)) return false;
  return role !== undefined && READING_RECORDERS.includes(role);
}
