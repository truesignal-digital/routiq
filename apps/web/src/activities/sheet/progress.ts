import { parseMoneyXaf } from "@/lib/format.js";
import {
  endpointText,
  isBlankCrew,
  isBlankEntry,
  isBlankLeg,
  isBlankSegment,
  type SheetFormValues,
} from "./form.js";

/** The sheet's sections, top to bottom, as Record a trip lays them out. */
export const SHEET_SECTIONS = ["vehicle", "legs", "references", "money"] as const;
export type SheetSectionId = (typeof SHEET_SECTIONS)[number];

/** The form fields each section holds, for "Still missing" links and a phone's error step. */
export const SHEET_SECTION_FIELDS: Readonly<Record<SheetSectionId, readonly string[]>> = {
  vehicle: ["primaryAssetId", "startedAt", "endedAt", "crew", "startReading", "endReading", "extraSegments"],
  legs: ["legs"],
  references: [
    "template",
    "branchCode",
    "activityTypeCode",
    "customerName",
    "seatsSold",
    "seatsAvailable",
    "cargoDescription",
    "cargoWeightKg",
    "clientReference",
    "description",
  ],
  money: ["entries"],
};

/** The fields a sheet cannot be recorded without, in the order the sheet asks for them. */
export const SHEET_REQUIRED = ["primaryAssetId", "startedAt", "endedAt", "branchCode", "activityTypeCode"] as const;
export type SheetRequiredField = (typeof SHEET_REQUIRED)[number];

const filled = (text: string) => text.trim() !== "";

export function missingRequired(values: SheetFormValues): SheetRequiredField[] {
  return SHEET_REQUIRED.filter((field) => !filled(values[field]));
}

/**
 * What the sheet may be saved without but the trip will miss, in the sheet's
 * order: the server closes a trip that lacks one of these with gaps.
 */
export type SheetBlank = "driver" | "km" | "route" | "customer" | "revenue";

export function blankOptional(values: SheetFormValues, { revenue }: { revenue: boolean }): SheetBlank[] {
  const blank: SheetBlank[] = [];
  if (values.crew.every(isBlankCrew)) blank.push("driver");
  if (!filled(values.startReading.value) || !filled(values.endReading.value)) blank.push("km");
  if (values.legs.every(isBlankLeg)) blank.push("route");
  if (!filled(values.customerName)) blank.push("customer");
  if (revenue && !values.entries.some((row) => row.direction === "REVENUE" && !isBlankEntry(row))) blank.push("revenue");
  return blank;
}

/** `datetime-local` text is local time without a zone, as `new Date` reads it. */
export function isStillToCome(localDateTime: string, now: Date = new Date()): boolean {
  return localDateTime !== "" && new Date(localDateTime).getTime() > now.getTime();
}

/**
 * What a started row still lacks: an untouched row is dropped at submit, a
 * half-filled one is refused until these are given (the sheet's own rules).
 */
export type SheetRowGap =
  | { field: `legs.${number}.origin` | `legs.${number}.destination`; kind: "origin" | "destination"; position: number }
  | { field: `entries.${number}.categoryCode` | `entries.${number}.amount`; kind: "category" | "amount"; position: number };

export function missingInRows(values: SheetFormValues): SheetRowGap[] {
  const gaps: SheetRowGap[] = [];
  values.legs.forEach((row, index) => {
    if (isBlankLeg(row)) return;
    const position = index + 1;
    if (!filled(endpointText(row.origin))) gaps.push({ field: `legs.${index}.origin`, kind: "origin", position });
    if (!filled(endpointText(row.destination))) {
      gaps.push({ field: `legs.${index}.destination`, kind: "destination", position });
    }
  });
  values.entries.forEach((row, index) => {
    if (isBlankEntry(row)) return;
    const position = index + 1;
    if (row.categoryCode === "") gaps.push({ field: `entries.${index}.categoryCode`, kind: "category", position });
    const amount = parseMoneyXaf(row.amount);
    if (amount === null || amount <= 0) gaps.push({ field: `entries.${index}.amount`, kind: "amount", position });
  });
  return gaps;
}

function wholeNumber(text: string): number | undefined {
  const trimmed = text.replace(/\s/g, "");
  return /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : undefined;
}

export interface SheetTotals {
  /** Where the first leg starts and the last one ends; absent when no leg names them. */
  from?: string;
  to?: string;
  /** The legs' distances added up; absent when no leg gives one. */
  distanceKm?: number;
  /** Revenue and expense lines charged to this trip; absent when there is none. */
  revenue?: number;
  expenses?: number;
}

/**
 * The trip's figures as the sheet says them so far. A line the clerk kept off
 * the trip (a repair to the truck) is not the trip's money and is left out;
 * nothing missing is counted as zero.
 */
export function sheetTotals(values: SheetFormValues): SheetTotals {
  const totals: SheetTotals = {};
  const legs = values.legs.filter((row) => !isBlankLeg(row));
  const from = legs.map((row) => endpointText(row.origin).trim()).find(filled);
  const to = legs.map((row) => endpointText(row.destination).trim()).findLast(filled);
  if (from !== undefined) totals.from = from;
  if (to !== undefined) totals.to = to;

  const distances = legs.map((row) => wholeNumber(row.distanceKm)).filter((km) => km !== undefined);
  if (distances.length > 0) totals.distanceKm = distances.reduce((sum, km) => sum + km, 0);

  for (const row of values.entries) {
    if (isBlankEntry(row) || !row.attributeToActivity) continue;
    const amount = parseMoneyXaf(row.amount);
    if (amount === null || amount <= 0) continue;
    if (row.direction === "REVENUE") totals.revenue = (totals.revenue ?? 0) + amount;
    else totals.expenses = (totals.expenses ?? 0) + amount;
  }
  return totals;
}
