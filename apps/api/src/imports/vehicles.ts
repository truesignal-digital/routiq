import {
  CHASSIS_NUMBER_MAX_LENGTH,
  REGISTRATION_NUMBER_MAX_LENGTH,
  TEMPLATE_CODES,
  TEMPLATE_FIELDS,
  type TemplateCode,
} from "@routiq/contracts";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { assets, auditEvents, categories, commands, importRows } from "../db/schema.js";
import { enabledPresets } from "../templates/registry.js";
import { dayStart, loadBranches, plateIdentity, text, tidyPlate, type BranchRefs } from "./company.js";
import {
  registerImportKind,
  type FieldValues,
  type ImportChoice,
  type ImportField,
  type ImportKind,
  type ImportQuestion,
  type PlannedCommand,
  type RowIssue,
} from "./kind.js";
import { LITRES, plain } from "./values.js";

export interface VehicleRefs extends BranchRefs {
  assetClasses: readonly ImportChoice[];
  fuelTypes: readonly ImportChoice[];
  presets: readonly TemplateCode[];
  existing: readonly { id: string; assetCode: string; plate: string | null; chassis: string | null }[];
}

const TEMPLATE_CHOICES: Record<TemplateCode, ImportChoice> = {
  TRUCKING: {
    code: "TRUCKING",
    labelFr: "Transport de marchandises",
    labelEn: "Trucking",
    names: ["Marchandises", "Fret", "Goods"],
  },
  PASSENGER_TRANSPORT: {
    code: "PASSENGER_TRANSPORT",
    labelFr: "Transport de voyageurs",
    labelEn: "Passenger transport",
    names: ["Voyageurs", "Passagers", "Passengers"],
  },
};

const UNITS: readonly ImportChoice[] = [
  { code: "KG", labelFr: "Kilogrammes", labelEn: "Kilograms", names: ["kg", "kilos"] },
  { code: "TONNE", labelFr: "Tonnes", labelEn: "Tonnes", names: ["t", "tonne"] },
  { code: "M3", labelFr: "Mètres cubes", labelEn: "Cubic metres", names: ["m3", "m³"] },
  { code: "SEAT", labelFr: "Places", labelEn: "Seats", names: ["place", "siège", "sièges", "seat"] },
];

const CUSTOM_NAMES: Record<string, readonly string[]> = {
  axleCount: ["Nombre d'essieux", "Essieux", "Nb essieux", "Axle count", "Axles"],
  bodyType: ["Type de carrosserie", "Carrosserie", "Body type", "Body"],
  tonnageCapacity: ["Tonnage", "Tonnage (t)", "Tonnage capacity"],
  seatCount: ["Nombre de places", "Nb places", "Places", "Places assises", "Seat count", "Seats"],
  lineType: ["Type de ligne", "Line type"],
};

const COMMON_CLASS_NAMES: Record<string, readonly string[]> = {
  TRUCK: ["Camions", "Poids lourd", "PL", "Trucks", "Lorry"],
  TRAILER: ["Remorques", "Semi-remorque", "Trailers", "Semi trailer"],
  BUS: ["Autobus", "Autocar", "Car", "Buses", "Coach"],
  VAN: ["Minibus", "Van", "Hiace"],
};

const FUEL_TYPE_NAMES: Record<string, readonly string[]> = {
  DIESEL: ["Gas-oil", "Gas oil", "Gazoil", "Gasoil", "Diesel"],
  PETROL: ["Super", "Super sans plomb", "Gasoline"],
};

/** On text without accents. ROUTIQ has no way yet to record a sale, so the person decides about these rows. */
const GONE_WORDS = /\b(vendue?s?|cedee?s?|reformee?s?|rebut|epave|sold|scrapped|written off|hors parc)\b/;

export const NOT_IN_SERVICE = "NOT_YET";

function fields(refs: VehicleRefs): readonly ImportField[] {
  const custom = [...new Map(refs.presets.flatMap((code) => TEMPLATE_FIELDS[code]).map((def) => [def.key, def])).values()];
  const onlyPassengers = refs.presets.length === 1 && refs.presets[0] === "PASSENGER_TRANSPORT";
  return [
    {
      code: "registrationNumber",
      type: "text",
      maxLength: REGISTRATION_NUMBER_MAX_LENGTH,
      names: [
        "Immatriculation", "Immat.", "N° immatriculation", "Numéro d'immatriculation", "Plaque", "Plaque d'immatriculation",
        "Matricule", "Registration number", "Registration", "Reg no", "Plate", "Plate number", "Licence plate", "License plate",
      ],
    },
    {
      code: "assetCode",
      type: "text",
      required: true,
      maxLength: 40,
      names: [
        "Code de l'actif", "Code actif", "Code", "Code véhicule", "Code interne", "Numéro interne", "N° parc", "Numéro de parc",
        "Asset code", "Vehicle code", "Fleet number", "Unit number",
      ],
    },
    {
      code: "assetClass",
      type: "choice",
      required: true,
      choices: refs.assetClasses,
      names: ["Type", "Catégorie", "Type de véhicule", "Catégorie de véhicule", "Genre", "Classe d'actif", "Asset class", "Vehicle type", "Category"],
    },
    {
      code: "branch",
      type: "choice",
      required: true,
      choices: refs.branches,
      names: ["Agence", "Branche", "Site", "Agence de rattachement", "Branch", "Office", "Location"],
      guesses: ["Ville", "Base", "Dépôt", "Depot"],
    },
    ...(refs.presets.length > 1
      ? [{
          code: "template",
          type: "choice" as const,
          required: true as const,
          choices: refs.presets.map((code) => TEMPLATE_CHOICES[code]),
          names: ["Modèle d'exploitation", "Activité", "Business template"],
        }]
      : []),
    { code: "manufacturer", type: "text", maxLength: 80, names: ["Marque", "Constructeur", "Make", "Manufacturer", "Brand"] },
    {
      code: "model",
      type: "text",
      maxLength: 80,
      names: ["Modèle", "Model"],
      guesses: ["Marque et modèle", "Marque / modèle", "Make and model", "Véhicule", "Désignation"],
    },
    {
      code: "modelYear",
      type: "year",
      min: 1950,
      max: 2100,
      names: ["Année", "Année modèle", "Année de fabrication", "Year", "Model year"],
      guesses: ["Année de mise en circulation"],
    },
    {
      code: "chassisNumber",
      type: "text",
      maxLength: CHASSIS_NUMBER_MAX_LENGTH,
      names: ["Numéro de châssis", "N° châssis", "N° de châssis", "Châssis", "VIN", "Chassis number", "Chassis"],
      guesses: ["Numéro de série"],
    },
    {
      code: "acquisitionDate",
      type: "date",
      past: true,
      fillsDown: true,
      names: ["Date d'achat", "Acheté le", "Acquis le", "Date d'acquisition", "Date bought", "Purchase date", "Acquisition date"],
    },
    {
      code: "acquisitionAmount",
      type: "amount",
      names: [
        "Prix d'achat", "Montant d'achat", "Montant d'acquisition", "Valeur d'achat", "Coût d'achat", "Price paid", "Purchase price",
        "Acquisition amount", "Purchase cost",
      ],
      guesses: ["Montant", "Prix", "Valeur", "Price", "Cost", "Amount"],
    },
    {
      code: "commissionedOn",
      type: "date",
      past: true,
      fillsDown: true,
      names: ["Mise en service", "Date de mise en service", "Mis en service le", "In service since", "In service date"],
      guesses: ["Date de mise en circulation", "Mise en circulation"],
    },
    {
      code: "odometer",
      type: "distance",
      names: ["Kilométrage", "Km", "Compteur", "Km compteur", "Kilométrage actuel", "Odometer", "Mileage"],
    },
    {
      code: "readingDate",
      type: "date",
      past: true,
      fillsDown: true,
      names: ["Date du relevé", "Date relevé", "Date du kilométrage", "Reading date", "Odometer date"],
    },
    { code: "fuelTypeCode", type: "choice", choices: refs.fuelTypes, names: ["Carburant", "Type de carburant", "Énergie", "Fuel type", "Fuel"] },
    {
      code: "tankLitres",
      type: "whole",
      unit: LITRES,
      min: 1,
      max: 99_999,
      names: [
        "Réservoir", "Réservoir (L)", "Réservoir (litres)", "Capacité réservoir", "Capacité du réservoir", "Capacité réservoir (L)", "Capacité du réservoir (L)", "Volume du réservoir",
        "Tank", "Tank (L)", "Tank size", "Tank size (L)", "Tank capacity", "Tank capacity (L)", "Fuel tank", "Fuel tank (L)",
      ],
    },
    { code: "capacityValue", type: "decimal", min: 0.001, names: ["Capacité", "Charge utile", "Capacity", "Payload"] },
    { code: "capacityUnit", type: "choice", choices: UNITS, names: ["Unité de capacité", "Unité", "Capacity unit", "Unit"] },
    ...custom.map((def): ImportField => ({
      code: `custom.${def.key}`,
      type: def.type === "number" ? "decimal" : "text",
      ...(def.type === "string" ? { maxLength: 80 } : {}),
      ...(def.required === true && onlyPassengers ? { required: true as const } : {}),
      names: CUSTOM_NAMES[def.key] ?? [def.key],
    })),
  ];
}

/** "camion benne" taken as a truck: "benne" is its body, and is not thrown away. */
function bodyWords(original: string | undefined, assetClass: string | undefined, refs: VehicleRefs): string | undefined {
  const choice = refs.assetClasses.find((candidate) => candidate.code === assetClass);
  if (original === undefined || choice === undefined) return undefined;
  const names = [choice.labelFr, choice.labelEn, ...(choice.names ?? [])].map(plain);
  const words = original.split(/\s+/);
  const rest = words.filter((word) => !names.includes(plain(word)));
  return rest.length > 0 && rest.length < words.length ? rest.join(" ") : undefined;
}

export const vehicleKind: ImportKind<VehicleRefs> = {
  code: "VEHICLES",
  module: "ASSETS",
  roles: ["DIRECTOR", "ADMIN"],
  groupBy: ["branch", "assetClass"],

  async load(tx, auth) {
    const choices = await tx
      .select({ kind: categories.kind, code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
      .from(categories)
      .where(and(eq(categories.workspaceId, auth.workspaceId), inArray(categories.kind, ["ASSET_CLASS", "FUEL_TYPE"]), eq(categories.active, true)))
      .orderBy(asc(categories.code));
    // Every vehicle of the company, also outside this person's branches: a plate is unique across all of them.
    const existing = await tx
      .select({ id: assets.id, assetCode: assets.assetCode, plate: assets.registrationNumber, chassis: assets.chassisNumber })
      .from(assets)
      .where(eq(assets.workspaceId, auth.workspaceId));
    const named = (kind: string, names: Record<string, readonly string[]>): ImportChoice[] =>
      choices.filter((row) => row.kind === kind).map(({ code, labelFr, labelEn }) => ({ code, labelFr, labelEn, names: names[code] ?? [] }));
    return {
      assetClasses: named("ASSET_CLASS", COMMON_CLASS_NAMES),
      fuelTypes: named("FUEL_TYPE", FUEL_TYPE_NAMES),
      ...(await loadBranches(tx, auth)),
      presets: await enabledPresets(tx, auth.workspaceId),
      existing,
    };
  },

  fields,

  questions({ matched, answers, rows, titleDates, refs }) {
    const questions: ImportQuestion[] = [];
    if (!matched.has("assetCode")) {
      questions.push({ code: "asset-code", type: "choice", options: [{ code: "PLATE" }], rows: rows.length });
    }
    if (!matched.has("branch") && refs.onlyBranch === undefined) {
      questions.push({ code: "branch", type: "choice", options: refs.branches, rows: rows.length });
    }
    if (!matched.has("assetClass")) {
      questions.push({ code: "assetClass", type: "choice", options: refs.assetClasses, rows: rows.length });
    }
    if (!matched.has("template") && refs.presets.length > 1) {
      questions.push({
        code: "template",
        type: "choice",
        options: TEMPLATE_CODES.filter((code) => refs.presets.includes(code)).map((code) => TEMPLATE_CHOICES[code]),
        rows: rows.length,
      });
    }
    questions.push({
      code: "in-service",
      type: "choice",
      options: [
        ...(matched.has("commissionedOn") ? [{ code: "COLUMN" }] : []),
        ...(matched.has("acquisitionDate") ? [{ code: "SINCE_PURCHASE" }] : []),
        { code: "SINCE_DATE" },
        { code: NOT_IN_SERVICE },
      ],
      rows: rows.length,
    });
    if (answers["in-service"] === "SINCE_DATE") {
      questions.push({ code: "in-service-date", type: "date", rows: rows.length });
    }
    if (matched.has("odometer") && !matched.has("readingDate")) {
      const suggestion = titleDates[0];
      questions.push({
        code: "reading-date",
        type: "date",
        ...(suggestion === undefined ? {} : { suggestion }),
        rows: rows.filter((row) => row["odometer"] !== undefined).length,
      });
    }
    return questions;
  },

  gone: (cells) => cells.some((cell) => GONE_WORDS.test(plain(cell))),

  complete(input, { answers, matched, refs }, { original, unread }) {
    const values: Record<string, string | number> = { ...input };
    const issues: RowIssue[] = [];
    const plate = text(values, "registrationNumber");
    if (plate !== undefined) values["registrationNumber"] = tidyPlate(plate);
    const fill = (field: string, value: string | undefined) => {
      if (values[field] === undefined && value !== undefined) values[field] = value;
    };
    if (!matched.has("assetCode") && answers["asset-code"] === "PLATE") fill("assetCode", text(values, "registrationNumber"));
    if (!matched.has("branch")) fill("branch", refs.onlyBranch ?? answers["branch"]);
    if (!matched.has("assetClass")) fill("assetClass", answers["assetClass"]);
    if (!matched.has("template")) fill("template", refs.presets.length === 1 ? refs.presets[0] : answers["template"]);
    if (values["template"] === "TRUCKING") fill("custom.bodyType", bodyWords(original["assetClass"], text(values, "assetClass"), refs));
    if (values["odometer"] !== undefined && !matched.has("readingDate")) fill("readingDate", answers["reading-date"]);
    if (values["odometer"] !== undefined && matched.has("readingDate") && values["readingDate"] === undefined) {
      issues.push({ field: "readingDate", code: "REQUIRED" });
    }

    switch (answers["in-service"]) {
      case "SINCE_PURCHASE":
        if (values["commissionedOn"] === undefined) fill("commissionedOn", text(values, "acquisitionDate"));
        if (values["commissionedOn"] === undefined && !unread.has("acquisitionDate")) issues.push({ field: "commissionedOn", code: "REQUIRED" });
        break;
      case "SINCE_DATE":
        fill("commissionedOn", answers["in-service-date"]);
        break;
      case "COLUMN":
        // An empty cell says this vehicle is not in service yet.
        break;
      case NOT_IN_SERVICE:
        delete values["commissionedOn"];
        break;
    }

    if ((values["capacityValue"] === undefined) !== (values["capacityUnit"] === undefined) && values["capacityValue"] !== undefined) {
      issues.push({ field: "capacityUnit", code: "REQUIRED" });
    }
    const template = text(values, "template");
    if (template !== undefined) {
      const known = TEMPLATE_FIELDS[template as TemplateCode] ?? [];
      for (const def of known) {
        if (def.required === true && values[`custom.${def.key}`] === undefined) {
          issues.push({ field: `custom.${def.key}`, code: "REQUIRED" });
        }
      }
      for (const field of Object.keys(values)) {
        if (field.startsWith("custom.") && !known.some((def) => `custom.${def.key}` === field)) {
          issues.push({ field, code: "NOT_FOR_THIS_KIND" });
        }
      }
    }
    return { values, issues };
  },

  keys(values) {
    const plate = text(values, "registrationNumber");
    const chassis = text(values, "chassisNumber");
    const code = text(values, "assetCode");
    return [
      ...(plate === undefined ? [] : [`plate:${plateIdentity(plate)}`]),
      ...(chassis === undefined ? [] : [`chassis:${plain(chassis)}`]),
      ...(code === undefined ? [] : [`code:${plain(code)}`]),
    ];
  },

  existing(values, refs, ownRecordId) {
    const plate = text(values, "registrationNumber");
    const chassis = text(values, "chassisNumber");
    const code = text(values, "assetCode");
    const others = refs.existing.filter((asset) => asset.id !== ownRecordId);
    const same = others.find(
      (asset) =>
        (plate !== undefined && asset.plate !== null && plateIdentity(asset.plate) === plateIdentity(plate)) ||
        (chassis !== undefined && asset.chassis !== null && plain(asset.chassis) === plain(chassis)),
    );
    if (same) return { recordId: same.id };
    const sameCode = code === undefined ? undefined : others.find((asset) => plain(asset.assetCode) === plain(code));
    if (sameCode === undefined) return undefined;
    // Without a plate on either side the code is all there is to go by.
    if (plate === undefined || sameCode.plate === null) return { recordId: sameCode.id };
    return { field: "assetCode", code: "TAKEN" };
  },

  plan(values, recordId, { timezone }) {
    const optional = (field: string, key = field) => (values[field] === undefined ? {} : { [key]: values[field] });
    const customValues = Object.fromEntries(
      Object.entries(values).filter(([field]) => field.startsWith("custom.")).map(([field, value]) => [field.slice("custom.".length), value]),
    );
    const planned: PlannedCommand[] = [
      {
        name: "register-asset",
        version: 2,
        payload: {
          assetId: recordId,
          assetCode: text(values, "assetCode"),
          assetClassCode: text(values, "assetClass"),
          templateCode: text(values, "template"),
          branchCode: text(values, "branch"),
          ...optional("registrationNumber"),
          ...optional("chassisNumber"),
          ...optional("manufacturer"),
          ...optional("model"),
          ...optional("modelYear"),
          ...optional("acquisitionDate"),
          ...optional("acquisitionAmount", "acquisitionAmountMinor"),
          ...optional("capacityValue"),
          ...optional("capacityUnit"),
          customValues,
        },
      },
    ];
    const commissionedOn = text(values, "commissionedOn");
    if (commissionedOn !== undefined) {
      planned.push({
        name: "commission-asset",
        version: 1,
        payload: { assetId: recordId, commissionedAt: dayStart(commissionedOn, timezone) },
        after: "register-asset",
      });
    }
    const readingDate = text(values, "readingDate");
    if (values["odometer"] !== undefined && readingDate !== undefined) {
      planned.push({
        name: "record-meter-reading",
        version: 1,
        payload: {
          // One reading per imported vehicle, so its id can follow from the vehicle's.
          readingId: recordId,
          assetId: recordId,
          readingType: "ODOMETER",
          value: values["odometer"],
          observedAt: dayStart(readingDate, timezone),
          source: "MANUAL",
        },
      });
    }
    if (values["fuelTypeCode"] !== undefined || values["tankLitres"] !== undefined) {
      planned.push({
        name: "update-asset-details",
        version: 2,
        payload: { assetId: recordId, ...optional("fuelTypeCode"), ...optional("tankLitres") },
        // The last command that changed the vehicle: it says which version of it this one changes.
        after: commissionedOn === undefined ? "register-asset" : "commission-asset",
      });
    }
    return planned;
  },

  async saved(tx, workspaceId, importId) {
    const [row] = await tx
      .select({
        records: sql<number>`count(*)::int`,
        // The price as the import saved it: a vehicle's details can be corrected afterwards.
        amount: sql<string>`coalesce(sum((${auditEvents.afterState}->>'acquisitionAmountMinor')::bigint), 0)::text`,
      })
      .from(assets)
      .innerJoin(commands, and(eq(commands.workspaceId, assets.workspaceId), eq(commands.id, assets.createdByCommandId)))
      .innerJoin(
        auditEvents,
        and(eq(auditEvents.workspaceId, commands.workspaceId), eq(auditEvents.commandId, commands.id), eq(auditEvents.entityId, assets.id)),
      )
      .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
      .where(and(eq(assets.workspaceId, workspaceId), eq(importRows.importId, importId)));
    return { records: row?.records ?? 0, totals: { acquisitionAmount: Number(row?.amount ?? 0) } };
  },
};

registerImportKind(vehicleKind);
