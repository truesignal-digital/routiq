import { and, eq, sql } from "drizzle-orm";
import { commands, importRows, meterReadings } from "../db/schema.js";
import { dayStart, loadFleet, settleVehicle, text, vehicleNamed, VEHICLE_NAMES, type FleetVehicle } from "./company.js";
import { registerImportKind, type FieldValues, type ImportField, type ImportKind } from "./kind.js";
import { loadOdometers, ODOMETER_NAMES, readingAgainst, type Odometers } from "./odometers.js";

export interface ReadingRefs {
  fleet: readonly FleetVehicle[];
  readings: Odometers;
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
    names: ODOMETER_NAMES,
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
    return { fleet: await loadFleet(tx, auth), readings: await loadOdometers(tx, auth) };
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
    const against = readingAgainst(known, day, value);
    return { differs: against === undefined ? [] : [{ field: "value", value: against.value, day: against.day }] };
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
