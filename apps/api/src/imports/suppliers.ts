import { SUPPLIER_KINDS, type SupplierKind } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { commands, importRows, parties } from "../db/schema.js";
import { registerImportKind, type FieldValues, type ImportChoice, type ImportField, type ImportKind, type ImportQuestion, type RowIssue } from "./kind.js";
import { plain } from "./values.js";

export interface SupplierRefs {
  /** Every active party: a name is used once, whether or not it is a supplier's. Only a supplier has a kind. */
  existing: readonly { id: string; name: string; supplierKind: string | null; phone: string | null }[];
}

export const PHONE_MAX_LENGTH = 40;

const KINDS: Record<SupplierKind, Omit<ImportChoice, "code">> = {
  GARAGE: { labelFr: "Garage", labelEn: "Garage", names: ["Garages", "Atelier", "Mécanique", "Workshop"] },
  FUEL_STATION: {
    labelFr: "Station-service",
    labelEn: "Fuel station",
    names: ["Station", "Stations-service", "Carburant", "Station essence", "Fuel", "Petrol station"],
  },
  PARTS_SELLER: {
    labelFr: "Vendeur de pièces",
    labelEn: "Parts seller",
    names: ["Pièces", "Pièces détachées", "Pièces auto", "Pièces de rechange", "Parts", "Spare parts"],
  },
  OTHER: { labelFr: "Autre", labelEn: "Other", names: ["Autres", "Divers"] },
};

const KIND_CHOICES: readonly ImportChoice[] = SUPPLIER_KINDS.map((code) => ({ code, ...KINDS[code] }));

const FIELDS: readonly ImportField[] = [
  {
    code: "displayName",
    type: "text",
    required: true,
    maxLength: 160,
    names: [
      "Fournisseur", "Nom", "Nom du fournisseur", "Raison sociale", "Société", "Entreprise", "Supplier", "Supplier name", "Name", "Company",
      "Company name", "Vendor",
    ],
  },
  {
    code: "supplierKind",
    type: "choice",
    required: true,
    choices: KIND_CHOICES,
    names: ["Activité", "Type", "Type de fournisseur", "Catégorie", "Genre", "Supplier type", "Kind", "Category"],
  },
  {
    code: "phone",
    type: "text",
    maxLength: PHONE_MAX_LENGTH,
    names: ["Téléphone", "Tél", "Tel", "N° de téléphone", "Numéro de téléphone", "Portable", "Mobile", "Phone", "Phone number", "Telephone"],
    guesses: ["Contact", "Numéro"],
  },
];

/** A number of Cameroon: nine digits from 2 or 6, with or without the country code. */
const ONE_PHONE = String.raw`(?:(?:\+|00)?\s*237[\s.-]*)?[26](?:[\s.-]*\d){8}`;
const PHONES = String.raw`${ONE_PHONE}(?:\s*[/,;]\s*${ONE_PHONE})*`;
const ONLY_PHONES = new RegExp(`^${PHONES}$`);
const NAME_THEN_PHONES = new RegExp(String.raw`^(.*?\S)(?:\s*[-–—:;,|(]\s*|\s+)(${PHONES})\)?$`);

/** "+237 600.00.01.02" and "600000102" are one number, written one way. Anything else stays as typed. */
export function tidyPhone(text: string): string {
  const typed = text.trim();
  if (!ONLY_PHONES.test(typed)) return typed;
  return typed
    .split(/[/,;]/)
    .map((one) => one.replace(/\D/g, "").slice(-9).replace(/^(\d{3})(\d{2})(\d{2})(\d{2})$/, "$1 $2 $3 $4"))
    .join(" / ");
}

function phoneInName(name: string): { name: string; phone: string } | undefined {
  const match = NAME_THEN_PHONES.exec(name);
  return match?.[1] === undefined || match[2] === undefined ? undefined : { name: match[1], phone: tidyPhone(match[2]) };
}

function nameOf(values: FieldValues): string | undefined {
  const name = values["displayName"];
  return name === undefined ? undefined : String(name);
}

export const supplierKind: ImportKind<SupplierRefs> = {
  code: "SUPPLIERS",
  module: "CORE",
  roles: ["DIRECTOR", "ADMIN"],
  groupBy: ["supplierKind"],

  async load(tx, auth) {
    const rows = await tx
      .select({ id: parties.id, name: parties.displayName, supplierKind: parties.supplierKind, phone: parties.phone })
      .from(parties)
      .where(and(eq(parties.workspaceId, auth.workspaceId), eq(parties.active, true)));
    return { existing: rows };
  },

  fields: () => FIELDS,

  questions({ matched, rows }) {
    const questions: ImportQuestion[] = [];
    if (!matched.has("phone")) {
      const withPhone = rows.filter((row) => row["phone"] !== undefined || phoneInName(nameOf(row) ?? "") !== undefined).length;
      if (withPhone > 0) questions.push({ code: "phone-in-name", type: "choice", options: [{ code: "SPLIT" }, { code: "KEEP" }], rows: withPhone });
    }
    if (!matched.has("supplierKind")) {
      questions.push({ code: "supplierKind", type: "choice", options: KIND_CHOICES, rows: rows.length });
    }
    return questions;
  },

  complete(input, { answers, matched }) {
    const values: Record<string, string | number> = { ...input };
    const issues: RowIssue[] = [];
    const name = nameOf(values);
    // Shown split until the question is answered: nothing can be confirmed before that.
    const split = matched.has("phone") || answers["phone-in-name"] === "KEEP" || name === undefined ? undefined : phoneInName(name);
    if (split !== undefined) {
      values["displayName"] = split.name;
      values["phone"] ??= split.phone;
    }
    if (values["phone"] !== undefined) {
      values["phone"] = tidyPhone(String(values["phone"]));
      if (values["phone"].length > PHONE_MAX_LENGTH) issues.push({ field: "phone", code: "TOO_LONG" });
    }
    if (!matched.has("supplierKind") && answers["supplierKind"] !== undefined) values["supplierKind"] ??= answers["supplierKind"];
    return { values, issues };
  },

  keys(values) {
    const name = plain(nameOf(values) ?? "");
    return name === "" ? [] : [name];
  },

  existing(values, { existing }) {
    const name = plain(nameOf(values) ?? "");
    const same = name === "" ? undefined : existing.find((party) => plain(party.name) === name);
    if (same === undefined) return undefined;
    if (same.supplierKind === null) return { field: "displayName", code: "TAKEN" };
    const phone = same.phone === null ? undefined : tidyPhone(same.phone);
    return {
      recordId: same.id,
      differs: [
        ...(values["phone"] === undefined || values["phone"] === phone ? [] : [{ field: "phone", ...(phone === undefined ? {} : { value: phone }) }]),
        ...(values["supplierKind"] === undefined || values["supplierKind"] === same.supplierKind ? [] : [{ field: "supplierKind", value: same.supplierKind }]),
      ],
    };
  },

  plan(values, recordId) {
    return [
      {
        name: "register-supplier",
        version: 1,
        payload: {
          supplierId: recordId,
          displayName: values["displayName"],
          kind: values["supplierKind"],
          ...(values["phone"] === undefined ? {} : { phone: values["phone"] }),
        },
      },
    ];
  },

  async saved(tx, workspaceId, importId) {
    const [row] = await tx
      .select({ records: sql<number>`count(*)::int` })
      .from(parties)
      .innerJoin(commands, and(eq(commands.workspaceId, parties.workspaceId), eq(commands.id, parties.createdByCommandId)))
      .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
      .where(and(eq(parties.workspaceId, workspaceId), eq(importRows.importId, importId)));
    return { records: row?.records ?? 0, totals: {} };
  },
};

registerImportKind(supplierKind);
