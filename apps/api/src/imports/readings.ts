import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { commands, importRows, meterReadings } from "../db/schema.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { workspaceTimezone } from "../reads/workspace-day.js";
import { dayStart, loadFleet, settleVehicle, text, vehicleNamed, VEHICLE_NAMES, type FleetVehicle } from "./company.js";
import { registerImportKind, type FieldValues, type ImportField, type ImportKind } from "./kind.js";

export interface ReadingRefs {
  fleet: readonly FleetVehicle[];
  /** The odometer readings that count today, by vehicle, oldest first. */
  readings: ReadonlyMap<string, readonly { id: string; day: string; value: number }[]>;
}

const FIELDS: readonly ImportField[] = [
  { code: "vehicle", type: "text", required: true, fillsDown: true, names: VEHICLE_NAMES },
  {
    code: "readingDate",
    type: "date",
    required: true,
    past: true,
    fillsDown: true,
    names: ["Date du relevé", "Date relevé", "Relevé le", "Date du kilométrage", "Reading date", "Odometer date", "Read on"],
    // Alone only: "Date d'achat" in a vehicle list is not the day the odometer was read.
    alone: ["Date", "Jour", "Day"],
  },
  {
    code: "value",
    type: "distance",
    required: true,
    names: [
      "Kilométrage", "Km", "Compteur", "Km compteur", "Kilométrage compteur", "Kilométrage actuel", "Index", "Index km", "Relevé", "Odometer", "Mileage",
      "Odometer reading", "Reading",
    ],
  },
];

function vehicleOf(values: FieldValues, refs: ReadingRefs): FleetVehicle | undefined {
  return vehicleNamed(refs.fleet, text(values, "vehicle"));
}

export const readingKind: ImportKind<ReadingRefs> = {
  code: "READINGS",
  module: "ASSETS",
  roles: ["DIRECTOR", "ADMIN"],
  groupBy: [],

  async load(tx, auth) {
    const timezone = await workspaceTimezone(tx, auth.workspaceId);
    const rows = await tx
      .select({ id: meterReadings.id, assetId: meterReadings.assetId, value: meterReadings.value, observedAt: meterReadings.observedAt })
      .from(meterReadings)
      .where(and(eq(meterReadings.workspaceId, auth.workspaceId), eq(meterReadings.readingType, "ODOMETER"), isNull(meterReadings.supersededById)))
      .orderBy(asc(meterReadings.observedAt), asc(meterReadings.createdAt));
    const readings = new Map<string, { id: string; day: string; value: number }[]>();
    for (const { id, assetId, value, observedAt } of rows) {
      const own = readings.get(assetId) ?? [];
      own.push({ id, day: currentBusinessDate(observedAt, timezone), value: Number(value) });
      readings.set(assetId, own);
    }
    return { fleet: await loadFleet(tx, auth), readings };
  },

  fields: () => FIELDS,

  questions({ matched, rows, titleDates }) {
    if (matched.has("readingDate")) return [];
    const suggestion = titleDates[0];
    return [{ code: "readingDate", type: "date", ...(suggestion === undefined ? {} : { suggestion }), rows: rows.length }];
  },

  complete(input, { answers, matched, refs }) {
    const values: Record<string, string | number> = { ...input };
    if (!matched.has("readingDate") && answers["readingDate"] !== undefined) values["readingDate"] ??= answers["readingDate"];
    return { values, issues: settleVehicle(values, refs.fleet) };
  },

  // Two readings of one day cannot both be the odometer of that day.
  keys(values) {
    return values["vehicle"] === undefined || values["readingDate"] === undefined ? [] : [`${values["vehicle"]}|${values["readingDate"]}`];
  },

  existing(values, refs, ownRecordId) {
    const vehicle = vehicleOf(values, refs);
    const [day, value] = [text(values, "readingDate"), values["value"]];
    if (vehicle === undefined || day === undefined || typeof value !== "number") return undefined;
    const known = (refs.readings.get(vehicle.id) ?? []).filter((reading) => reading.id !== ownRecordId);
    const same = known.find((reading) => reading.day === day && reading.value === value);
    if (same !== undefined) return { recordId: same.id };
    // A distance that goes down makes the kilometres driven unknown. Said here, and never a reason to refuse the reading.
    // A file has no hour, so nothing says which of two readings of one day came first.
    const against = known.find((reading) => reading.day === day || (reading.day < day ? reading.value > value : reading.value < value));
    return { differs: against === undefined ? [] : [{ field: "value", value: against.value }] };
  },

  plan(values, recordId, { refs, timezone }) {
    return [
      {
        name: "record-meter-reading",
        version: 1,
        payload: {
          readingId: recordId,
          assetId: vehicleOf(values, refs)?.id,
          readingType: "ODOMETER",
          value: values["value"],
          observedAt: dayStart(String(values["readingDate"]), timezone),
          source: "MANUAL",
        },
      },
    ];
  },

  async saved(tx, workspaceId, importId) {
    const [row] = await tx
      .select({ records: sql<number>`count(*)::int` })
      .from(meterReadings)
      .innerJoin(commands, and(eq(commands.workspaceId, meterReadings.workspaceId), eq(commands.id, meterReadings.createdByCommandId)))
      .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
      .where(and(eq(meterReadings.workspaceId, workspaceId), eq(importRows.importId, importId)));
    return { records: row?.records ?? 0, totals: {} };
  },
};

registerImportKind(readingKind);
