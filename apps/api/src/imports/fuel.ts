import { FUEL_CATEGORY_CODE } from "@routiq/contracts";
import { and, eq, isNotNull } from "drizzle-orm";
import { assets } from "../db/schema.js";
import { dayStart, text, vehicleNamed, VEHICLE_NAMES } from "./company.js";
import {
  alreadyRecorded,
  branchField,
  DESCRIPTION_MAX_LENGTH,
  entryIssues,
  entryQuestions,
  expenseKind,
  expensePayload,
  fuelByMonth,
  fuelTwice,
  LEAVE_OUT,
  paymentField,
  referenceField,
  REMARK_NAMES,
  repeats,
  savedEntries,
  settleNamedVehicle,
  unknownVehicles,
  type ExpenseRefs,
} from "./expenses.js";
import { registerImportKind, type FieldValues, type ImportField, type ImportKind, type JudgedRow, type RowIssue, type RowNote, type RowSet } from "./kind.js";
import { loadOdometers, ODOMETER_NAMES, readingAgainst, type Odometer, type Odometers } from "./odometers.js";
import { LITRES } from "./values.js";

export interface FuelRefs extends ExpenseRefs {
  readings: Odometers;
  /** Litres each vehicle's tank holds, where ROUTIQ knows it. */
  tanks: ReadonlyMap<string, number>;
}

const ROUND = "ROUND";

function fieldsOf(refs: FuelRefs): readonly ImportField[] {
  return [
    {
      code: "economicDate", type: "date", required: true, past: true, fillsDown: true,
      names: ["Date", "Date du plein", "Date plein", "Date de ravitaillement", "Jour", "Date of fill", "Fuel date", "Transaction date", "Day"],
    },
    { code: "vehicle", type: "text", fillsDown: true, names: VEHICLE_NAMES },
    {
      code: "litres", type: "decimal", unit: LITRES, min: 0.1, max: 99_999.9, summed: true, telling: true,
      names: [
        "Litres", "Litre", "Litrage", "Nombre de litres", "Nb litres", "Nbre litres", "Quantité (L)", "Quantité (litres)", "Quantité en litres", "Quantité litres", "Qté (L)", "Qté litres",
        "Volume (L)", "Litres servis", "Liters", "Quantity (L)", "Qty (L)", "Volume",
      ],
      guesses: ["Quantité", "Qté", "Quantity", "Qty", "Litres"],
    },
    {
      // Not "Prix": in a list of fills that is as often the price of a litre.
      code: "amountMinor", type: "amount", required: true, min: 1,
      names: ["Montant", "Montant FCFA", "Montant XAF", "Montant TTC", "Montant payé", "Montant total", "Total", "Somme", "Dépense", "Coût total", "Amount", "Total amount", "Total cost", "Paid"],
      guesses: ["Montant", "Amount"],
    },
    { code: "odometer", type: "distance", names: ODOMETER_NAMES },
    { code: "supplier", type: "text", maxLength: 160, names: ["Station", "Station-service", "Fournisseur", "Payé à", "Bénéficiaire", "Fuel station", "Supplier", "Vendor", "Paid to"] },
    paymentField,
    referenceField,
    { code: "description", type: "text", maxLength: DESCRIPTION_MAX_LENGTH, names: ["Description", "Libellé", "Motif", ...REMARK_NAMES] },
    branchField(refs),
  ];
}

/** A list of expenses reads like a list of fills: only the litres tell a repair from fuel. */
function withoutLitres(rows: readonly JudgedRow[]): RowSet | undefined {
  const found = rows.filter(({ values, original }) => values["litres"] === undefined && (original["litres"] ?? "").trim() === "");
  return found.length === 0 ? undefined : { code: "no-litres", rows: found.map(({ id }) => ({ id })) };
}

/** Often a formula such as the amount over the price of a litre, where ROUTIQ keeps one decimal. */
function litresDecimals(rows: readonly JudgedRow[]): RowSet | undefined {
  const found = rows.filter((row) => row.values["exactLitres"] !== undefined);
  return found.length === 0
    ? undefined
    : { code: "litres-decimals", rows: found.map(({ id, values }) => ({ id, against: [String(values["exactLitres"])] })), options: [{ code: ROUND }, { code: "FIX" }, LEAVE_OUT] };
}

function readingsOf(values: FieldValues, refs: FuelRefs, ownRecordId: string | undefined): { day: string; value: number; assetId: string; known: readonly Odometer[] } | undefined {
  const assetId = vehicleNamed(refs.fleet, text(values, "vehicle"))?.id;
  const [day, value] = [text(values, "economicDate"), values["odometer"]];
  if (assetId === undefined || day === undefined || typeof value !== "number") return undefined;
  return { day, value, assetId, known: (refs.readings.get(assetId) ?? []).filter((reading) => reading.id !== ownRecordId) };
}

export const fuelKind: ImportKind<FuelRefs> = {
  code: "FUEL",
  module: "FINANCE",
  roles: ["DIRECTOR", "ADMIN"],
  confirmRoles: ["DIRECTOR"],
  groupBy: ["branchCode"],

  async load(tx, auth) {
    const known = await tx
      .select({ id: assets.id, tankLitres: assets.tankLitres })
      .from(assets)
      .where(and(eq(assets.workspaceId, auth.workspaceId), isNotNull(assets.tankLitres)));
    const tanks = new Map(known.flatMap(({ id, tankLitres }) => (tankLitres === null ? [] : [[id, tankLitres] as const])));
    return { ...(await expenseKind.load(tx, auth)), readings: await loadOdometers(tx, auth), tanks };
  },

  fields: fieldsOf,
  questions: (input) => entryQuestions(input, ["branchCode", "paymentMethod"]),
  sets: [withoutLitres, fuelTwice, fuelByMonth, alreadyRecorded, repeats, litresDecimals, unknownVehicles],

  complete(input, context, row) {
    const { refs, answers } = context;
    const values: Record<string, string | number> = { ...input, categoryCode: FUEL_CATEGORY_CODE };
    const issues: RowIssue[] = [];
    const notes: RowNote[] = [];
    if (!refs.categories.some(({ code }) => code === FUEL_CATEGORY_CODE)) issues.push({ code: "NO_FUEL_CATEGORY" });

    for (const field of ["branchCode", "paymentMethod"]) {
      const answer = answers[field] ?? (field === "branchCode" ? refs.onlyBranch : undefined);
      if (answer !== undefined && !row.unread.has(field)) values[field] ??= answer;
    }

    const litres = values["litres"];
    if (typeof litres === "number") {
      // 8.45 times ten is 84.49999999999999 to a computer, and still rounds up.
      const rounded = Math.round(Number((litres * 10).toPrecision(12))) / 10;
      if (rounded !== litres) {
        values["exactLitres"] = litres;
        if (answers["litres-decimals"] === ROUND) values["litres"] = rounded;
        else issues.push({ field: "litres", code: "TOO_PRECISE" });
      }
    }

    settleNamedVehicle(values, context, issues, notes);
    const tank = refs.tanks.get(vehicleNamed(refs.fleet, text(values, "vehicle"))?.id ?? "");
    if (tank !== undefined && Number(values["litres"]) > tank) notes.push({ code: "ABOVE_TANK", field: "litres", value: tank });
    issues.push(...entryIssues(values, refs));
    return { values, issues, notes };
  },

  // Two equal fills of one day are asked about by `repeats`.
  keys: () => [],

  existing(values, refs, ownRecordId) {
    const reading = readingsOf(values, refs, ownRecordId);
    if (reading === undefined || reading.known.some(({ day, value }) => day === reading.day && value === reading.value)) return undefined;
    const against = readingAgainst(reading.known, reading.day, reading.value);
    return against === undefined ? undefined : { differs: [{ field: "odometer", value: against.value, day: against.day }] };
  },

  // A bill paid in two parts writes one reading twice.
  shared(values) {
    const [vehicle, day, odometer] = [values["vehicle"], values["economicDate"], values["odometer"]];
    return vehicle === undefined || day === undefined || odometer === undefined ? undefined : { key: `${vehicle}|${day}|${odometer}`, alike: [], only: false };
  },

  plan(values, recordId, { refs, timezone }, sharedBy) {
    const reading = readingsOf(values, refs, recordId);
    const isNew = reading !== undefined && sharedBy === undefined && !reading.known.some(({ day, value }) => day === reading.day && value === reading.value);
    return [
      { name: "record-expense", version: 3, payload: { ...expensePayload(values, recordId, refs), ...(values["litres"] === undefined ? {} : { litres: values["litres"] }) } },
      ...(isNew
        ? [
            {
              name: "record-meter-reading",
              version: 1,
              payload: { readingId: recordId, assetId: reading.assetId, readingType: "ODOMETER", value: reading.value, observedAt: dayStart(reading.day, timezone), source: "MANUAL" },
            },
          ]
        : []),
    ];
  },

  async saved(tx, workspaceId, importId) {
    const { records, waiting, spent, litres, fields } = await savedEntries(tx, workspaceId, importId);
    return { records, waiting, totals: { amountMinor: spent, ...(fields.has("litres") ? { litres } : {}) } };
  },
};

registerImportKind(fuelKind);
