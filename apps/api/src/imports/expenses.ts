import { FUEL_CATEGORY_CODE, STOCK_ONLY_CATEGORY_CODES } from "@routiq/contracts";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { auditEvents, categories, commands, financialEntries, financialPostings, importRows, importSheets, postingPeriods, workspaces } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { choiceInName, loadBranches, loadFleet, loadSuppliers, settleVehicle, text, vehicleNamed, VEHICLE_NAMES, type BranchRefs, type FleetVehicle } from "./company.js";
import {
  registerImportKind,
  type FieldValues,
  type ImportChoice,
  type ImportField,
  type ImportKind,
  type ImportQuestion,
  type JudgeContext,
  type JudgedRow,
  type KindContext,
  type QuestionInput,
  type RowIssue,
  type RowNote,
  type RowPlace,
  type RowSet,
  type SheetName,
} from "./kind.js";
import { plain } from "./values.js";

export interface RecordedEntry {
  id: string;
  direction: "EXPENSE" | "REVENUE";
  day: string;
  amount: number;
  /** Several when the entry was shared between vehicles. */
  vehicles: readonly string[];
  category: string;
  reference: string | null;
  description?: string | null;
}

export interface ExpenseRefs extends BranchRefs {
  fleet: readonly FleetVehicle[];
  categories: readonly ImportChoice[];
  incomeCategories: readonly ImportChoice[];
  /** Active suppliers, by their name in plain words. */
  suppliers: ReadonlyMap<string, string>;
  /** Months that are closed, YYYY-MM. */
  closedMonths: ReadonlySet<string>;
  entries: readonly RecordedEntry[];
  /** The language the company keeps its records in. */
  english: boolean;
}

/** What companies write for the categories every pack has. A company's own categories go by their names. */
const CATEGORY_WORDS: Readonly<Record<string, readonly string[]>> = {
  [FUEL_CATEGORY_CODE]: ["Gasoil", "Gas-oil", "Gazoil", "Carburant", "Essence", "Diesel", "Fuel", "Petrol"],
  REPAIRS: ["Réparation", "Vidange", "Entretien", "Main d'œuvre", "Garage", "Repair", "Maintenance", "Service"],
  PARTS: ["Pneu", "Pneus", "Pièce", "Pièces", "Batterie", "Pièces détachées", "Tyre", "Tyres", "Tire", "Spare parts", "Battery"],
  INSURANCE: ["Assurance", "Assurances"],
  DRIVER_ALLOWANCE: ["Ration", "Ration chauffeur", "Frais de route", "Allowance"],
  TOLLS: ["Péage", "Péages", "Toll"],
  PARKING: ["Parking", "Stationnement"],
};

export const PAYMENT_METHODS: readonly ImportChoice[] = [
  { code: "CASH", labelFr: "Espèces", labelEn: "Cash", names: ["Espèce", "Liquide", "Caisse", "Comptant"] },
  { code: "MOMO", labelFr: "MTN MoMo", labelEn: "MTN MoMo", names: ["MoMo", "Mobile Money", "MTN", "MTN Mobile Money"] },
  { code: "OM", labelFr: "Orange Money", labelEn: "Orange Money", names: ["Orange"] },
  { code: "BANK", labelFr: "Banque", labelEn: "Bank", names: ["Virement", "Virement bancaire", "Chèque", "Carte", "Carte bancaire", "Transfer", "Bank transfer", "Cheque", "Card"] },
  { code: "OTHER", labelFr: "Autre", labelEn: "Other" },
];

const FREE_TEXT = ["Libellé", "Description", "Désignation", "Motif", "Objet", "Intitulé", "Details"];

export const paymentField: ImportField = {
  code: "paymentMethod",
  type: "choice",
  required: true,
  choices: PAYMENT_METHODS,
  names: ["Payé par", "Mode de paiement", "Moyen de paiement", "Mode de règlement", "Règlement", "Paiement", "Payment method", "Paid by", "Payment"],
};

export const referenceField: ImportField = {
  code: "sourceReference",
  type: "text",
  maxLength: 160,
  names: ["Référence", "Réf", "N° pièce", "N° facture", "Numéro de facture", "N° reçu", "Reçu", "Txn ID", "Transaction ID", "Reference", "Ref", "Invoice", "Invoice number", "Receipt number"],
};

export const branchField = (refs: BranchRefs): ImportField => ({ code: "branchCode", type: "choice", required: true, choices: refs.branches, names: ["Agence", "Branche", "Succursale", "Branch", "Site"] });

/** What `record-expense` and `record-revenue` accept. */
export const DESCRIPTION_MAX_LENGTH = 500;
export const REMARK_NAMES = ["Détail", "Détails", "Observation", "Observations", "Commentaire", "Remarque", "Remarques", "Notes", "Note", "Comment", "Comments"];

function fieldsOf(refs: ExpenseRefs): readonly ImportField[] {
  return [
    { code: "economicDate", type: "date", required: true, past: true, fillsDown: true, names: ["Date", "Date dépense", "Date de la dépense", "Jour", "Expense date", "Transaction date", "Day"] },
    {
      code: "amountMinor",
      type: "amount",
      required: true,
      signed: true,
      names: ["Montant", "Montant FCFA", "Montant XAF", "Montant TTC", "Montant payé", "Débit", "Dépense", "Somme", "Coût", "Prix", "Amount", "Debit", "Cost", "Paid"],
      guesses: ["Montant", "Amount"],
    },
    { code: "refund", type: "amount", names: ["Crédit", "Credit", "Remboursement", "Refund", "Avoir"] },
    { code: "vehicle", type: "text", names: VEHICLE_NAMES },
    {
      code: "categoryCode",
      type: "choice",
      required: true,
      choices: refs.categories,
      names: ["Catégorie", "Catégorie de dépense", "Nature", "Nature de la dépense", "Type de dépense", "Type", "Rubrique", "Poste", "Category", "Expense type"],
      alone: FREE_TEXT,
    },
    { code: "supplier", type: "text", maxLength: 160, names: ["Fournisseur", "Bénéficiaire", "Payé à", "Garage", "Station", "Prestataire", "Vendor", "Supplier", "Payee", "Paid to"] },
    paymentField,
    referenceField,
    { code: "description", type: "text", maxLength: DESCRIPTION_MAX_LENGTH, names: REMARK_NAMES, alone: FREE_TEXT },
    branchField(refs),
  ];
}

const INCLUDE = { code: "INCLUDE" };
export const LEAVE_OUT = { code: "LEAVE_OUT" };

/** Money that came back: a credit, or an amount below zero. */
function cameBack(values: FieldValues): number | undefined {
  const [amount, refund] = [values["amountMinor"], values["refund"]];
  if (typeof refund === "number") return refund;
  return typeof amount === "number" && amount < 0 ? -amount : undefined;
}

function amountOf(values: FieldValues): number | undefined {
  const amount = values["amountMinor"];
  return cameBack(values) ?? (typeof amount === "number" ? amount : undefined);
}

export const month = (day: string) => day.slice(0, 7);

const FUEL_WORDS = (CATEGORY_WORDS[FUEL_CATEGORY_CODE] ?? []).map(plain);
const POINTS_ELSEWHERE = [
  "voir", "cf", "feuille", "see", "sheet", "recap", "mois", "month", "monthly", "mensuel",
  "janv", "janvier", "fev", "fevr", "fevrier", "mars", "avril", "avr", "mai", "juin", "juil", "juillet", "aout", "sept", "septembre", "oct", "octobre", "nov",
  "novembre", "dec", "decembre", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
];

const holds = (words: string, some: readonly string[]) => some.some((one) => ` ${words} `.includes(` ${one} `));
const wordsOf = ({ original }: JudgedRow) => plain([original["categoryCode"], original["description"]].join(" "));

/** Its category once that is settled, and until then what the row or its sheet calls it. */
function isFuel(row: JudgedRow): boolean {
  const category = row.values["categoryCode"];
  return category === undefined ? holds(wordsOf(row), FUEL_WORDS) || holds(plain(row.sheet.name), FUEL_WORDS) : category === FUEL_CATEGORY_CODE;
}

interface FuelMoney {
  day: string;
  amount: number;
}

const sumOf = (some: readonly { amount: number }[]) => some.reduce((sum, one) => sum + one.amount, 0);

/** What the fills of a month can come to: those of the file, those of ROUTIQ, or both, where a fill found in both counts once or twice. */
function monthTotals(file: readonly FuelMoney[], ours: readonly FuelMoney[]): number[] {
  const key = ({ day, amount }: FuelMoney) => `${day}|${amount}`;
  const left = ours.map(key);
  let inBoth = 0;
  for (const fill of file) {
    const at = left.indexOf(key(fill));
    if (at === -1) continue;
    left.splice(at, 1);
    inBoth += fill.amount;
  }
  const [filed, recorded] = [sumOf(file), sumOf(ours)];
  return [filed, recorded, filed + recorded - inBoth, filed + recorded].filter((total) => total > 0);
}

function byMonth<Line extends FuelMoney>(lines: readonly Line[]): Map<string, Line[]> {
  const months = new Map<string, Line[]>();
  for (const line of lines) months.set(month(line.day), [...(months.get(month(line.day)) ?? []), line]);
  return months;
}

function fuelInFile(rows: readonly JudgedRow[]) {
  return rows.flatMap((row) => {
    const [day, amount] = [text(row.values, "economicDate"), row.values["amountMinor"]];
    return day !== undefined && typeof amount === "number" && amount > 0 && isFuel(row) ? [{ row, day, amount, named: vehicleSaid(row) }] : [];
  });
}

function fuelRecorded({ refs, ownRecordIds }: JudgeContext<ExpenseRefs>): readonly RecordedEntry[] {
  return refs.entries.filter((entry) => entry.direction === "EXPENSE" && entry.category === FUEL_CATEGORY_CODE && !ownRecordIds.has(entry.id));
}

/**
 * A line a month such as "Carburant Janv (voir feuille Carburant)" beside the
 * fills themselves. Both are true on paper, and together they double the fuel.
 */
export function fuelTwice(rows: readonly JudgedRow[], context: JudgeContext<ExpenseRefs>): RowSet | undefined {
  const fuel = fuelInFile(rows);
  const fills = byMonth(fuel.filter((line) => line.named));
  const recorded = byMonth(fuelRecorded(context).filter((entry) => entry.vehicles.length > 0));
  const found = [...byMonth(fuel.filter((line) => !line.named))].flatMap(([own, lines]) => {
    const totals = monthTotals(fills.get(own) ?? [], recorded.get(own) ?? []);
    return lines.flatMap((line) => {
      const same = totals.find((total) => total === sumOf(lines) || total === line.amount);
      return same !== undefined || holds(wordsOf(line.row), POINTS_ELSEWHERE) ? [{ id: line.row.id, same: same === undefined ? undefined : `${own}=${same}` }] : [];
    });
  });
  if (found.length === 0) return undefined;
  return {
    code: "fuel-twice",
    rows: found.map(({ id, same }) => ({ id, against: same === undefined ? [] : [same] })),
    ...(found.every((line) => line.same !== undefined) ? { suggestion: LEAVE_OUT.code } : {}),
  };
}

/** The other way round: the month was typed into ROUTIQ as one amount, and the file now brings its fills. */
export function fuelByMonth(rows: readonly JudgedRow[], context: JudgeContext<ExpenseRefs>): RowSet | undefined {
  const fuel = byMonth(fuelInFile(rows));
  const recorded = byMonth(fuelRecorded(context));
  const found = [...fuel].flatMap(([own, lines]) => {
    const [months, fills] = [recorded.get(own)?.filter((entry) => entry.vehicles.length === 0) ?? [], recorded.get(own)?.filter((entry) => entry.vehicles.length > 0) ?? []];
    if (months.length === 0) return [];
    // One of these lines on the very day of the entry is `alreadyRecorded`, which can show the two side by side.
    const asked = (some: typeof lines) => some.filter((line) => !months.some((entry) => entry.day === line.day && entry.amount === line.amount));
    const parts = [lines, lines.filter((line) => line.named)];
    const wholes = [sumOf(months), ...months.map((entry) => entry.amount)];
    for (const part of parts) {
      const same = part.length === 0 ? undefined : monthTotals(part, fills).find((total) => wholes.includes(total));
      if (same !== undefined) return asked(part).map(({ row }) => ({ id: row.id, against: `${own}=${same}`, same: true }));
    }
    const said = months.filter((entry) => holds(plain(entry.description ?? ""), POINTS_ELSEWHERE));
    return said.length === 0 ? [] : asked(lines).map(({ row }) => ({ id: row.id, against: `${own}=${sumOf(said)}`, same: false }));
  });
  if (found.length === 0) return undefined;
  return { code: "fuel-by-month", rows: found.map(({ id, against }) => ({ id, against: [against] })), ...(found.every(({ same }) => same) ? { suggestion: LEAVE_OUT.code } : {}) };
}

function vehicleSaid({ values }: JudgedRow): boolean {
  return values["vehicle"] !== undefined || values["unknownVehicle"] !== undefined;
}

function refunds(rows: readonly JudgedRow[], { refs }: JudgeContext<ExpenseRefs>): RowSet | undefined {
  const found = rows.filter((row) => cameBack(row.values) !== undefined);
  return found.length === 0
    ? undefined
    : { code: "refunds", rows: found.map(({ id }) => ({ id })), options: [...refs.incomeCategories.map(({ code, labelFr, labelEn }) => ({ code, labelFr, labelEn })), LEAVE_OUT] };
}

/**
 * Two amounts of one day are often two real tolls, so rows are matched one to
 * one with what ROUTIQ holds, never all with the first. The decision covers
 * every entry like the row, so one more of them is asked about.
 */
export function alreadyRecorded(rows: readonly JudgedRow[], { refs, ownRecordIds }: JudgeContext<ExpenseRefs>): RowSet | undefined {
  const recorded = new Map<string, RecordedEntry[]>();
  for (const entry of refs.entries) {
    if (ownRecordIds.has(entry.id)) continue;
    const key = `${entry.direction}|${entry.day}|${entry.amount}`;
    recorded.set(key, [...(recorded.get(key) ?? []), entry]);
  }
  const taken = new Set<string>();
  const found: { id: string; entry: RecordedEntry; against: string[] }[] = [];
  for (const { id, saved, values } of rows) {
    // A saved row takes no entry: one typed in since would then pass for it, and the row still waiting would go in unasked.
    if (saved) continue;
    const [day, amount] = [text(values, "economicDate"), amountOf(values)];
    if (day === undefined || amount === undefined) continue;
    const candidates = recorded.get(`${cameBack(values) === undefined ? "EXPENSE" : "REVENUE"}|${day}|${amount}`) ?? [];
    const vehicle = vehicleNamed(refs.fleet, text(values, "vehicle"))?.id;
    const reference = text(values, "sourceReference");
    const ranked = candidates
      .filter((entry) => vehicle === undefined || entry.vehicles.length === 0 || entry.vehicles.includes(vehicle))
      .map((entry) => ({ entry, reference: reference !== undefined && entry.reference !== null && plain(reference) === plain(entry.reference) }))
      // Two receipts with a number each are two expenses.
      .filter((one) => one.reference || reference === undefined || one.entry.reference === null)
      .map((one) => ({ ...one, close: Number(one.reference) * 4 + Number(vehicle !== undefined && one.entry.vehicles.includes(vehicle)) * 2 + Number(one.entry.category === values["categoryCode"]) }))
      .sort((left, right) => right.close - left.close);
    const best = ranked.find((one) => !taken.has(one.entry.id));
    if (best === undefined) continue;
    taken.add(best.entry.id);
    found.push({ id, entry: best.entry, against: ranked.map((one) => one.entry.id) });
  }
  return found.length === 0
    ? undefined
    : { code: "already-recorded", rows: found.map(({ id, entry, against }) => ({ id, against, is: { existing: { recordId: entry.id } } })), suggestion: LEAVE_OUT.code };
}

/** A real second expense and a line pasted twice look the same. Only the company's own receipt number tells them apart. */
export function repeats(rows: readonly JudgedRow[]): RowSet | undefined {
  const firsts = new Map<string, RowPlace>();
  const again: { id: string; against: string[]; is: { repeats: RowPlace }; numbered: boolean }[] = [];
  for (const { id, place, values, original } of rows) {
    if (values["economicDate"] === undefined || amountOf(values) === undefined) continue;
    const said = ["categoryCode", "description", "vehicle", "supplier", "litres", "odometer"].map((field) => plain(text(original, field) ?? text(values, field) ?? ""));
    const key = JSON.stringify([values["economicDate"], amountOf(values), cameBack(values) !== undefined, values["vehicle"] ?? "", plain(text(values, "sourceReference") ?? ""), ...said]);
    const first = firsts.get(key);
    if (first === undefined) firsts.set(key, place);
    // Not the words: other answers of the same screen can fill those in.
    else again.push({ id, against: [`${first.sheet}.${first.line}|${values["economicDate"]}|${amountOf(values)}`], is: { repeats: first }, numbered: values["sourceReference"] !== undefined });
  }
  if (again.length === 0) return undefined;
  return { code: "repeats", rows: again.map(({ id, against, is }) => ({ id, against, is })), ...(again.every((row) => row.numbered) ? { suggestion: LEAVE_OUT.code } : {}) };
}

const WITHOUT_VEHICLE = "WITHOUT_VEHICLE";

export function unknownVehicles(rows: readonly JudgedRow[]): RowSet | undefined {
  const found = rows.filter((row) => row.values["unknownVehicle"] !== undefined);
  return found.length === 0
    ? undefined
    : { code: "unknown-vehicles", rows: found.map(({ id }) => ({ id })), options: [{ code: "FIX" }, { code: WITHOUT_VEHICLE }, LEAVE_OUT] };
}

/** The vehicle a row names. One nobody knows is asked about, and its name stays on the expense when it goes in without. */
export function settleNamedVehicle(values: Record<string, string | number>, { refs, answers }: KindContext<ExpenseRefs>, issues: RowIssue[], notes: RowNote[]): void {
  const said = text(values, "vehicle");
  const wrong = settleVehicle(values, refs.fleet);
  if (wrong.length === 0 || said === undefined) return;
  values["unknownVehicle"] = said;
  if (answers["unknown-vehicles"] !== WITHOUT_VEHICLE) {
    issues.push(...wrong);
    return;
  }
  delete values["vehicle"];
  // Alone the name would not say what was paid for.
  const category = refs.categories.find(({ code }) => code === values["categoryCode"]);
  const what = values["description"] ?? (refs.english ? category?.labelEn : category?.labelFr);
  values["description"] = [what, said].filter((part) => part !== undefined).join(", ");
  notes.push({ code: "WITHOUT_VEHICLE" });
}

/** What stands in the way whatever the money was for. */
export function entryIssues(values: FieldValues, refs: ExpenseRefs): RowIssue[] {
  const day = text(values, "economicDate");
  return [
    ...((text(values, "description")?.length ?? 0) > DESCRIPTION_MAX_LENGTH ? [{ field: "description", code: "TOO_LONG" }] : []),
    ...(day !== undefined && refs.closedMonths.has(month(day)) ? [{ code: "MONTH_CLOSED" }] : []),
  ];
}

export function entryQuestions({ refs, lacking }: QuestionInput<ExpenseRefs>, fields: readonly ("branchCode" | "categoryCode" | "paymentMethod")[]): ImportQuestion[] {
  /** Sheets named "Carburant" or "Douala" say it for the rows that do not. */
  const suggested = (sheets: readonly SheetName[], choices: readonly ImportChoice[]) => {
    const found = new Set(sheets.map((sheet) => choiceInName(sheet.name, choices)));
    const [only] = found;
    return found.size === 1 && only !== undefined ? { suggestion: only } : {};
  };
  const options = (choices: readonly ImportChoice[]) => choices.map(({ code, labelFr, labelEn }) => ({ code, labelFr, labelEn }));
  const ask = (code: string, choices: readonly ImportChoice[]): ImportQuestion[] => {
    const { rows, sheets } = lacking(code);
    return rows === 0 ? [] : [{ code, type: "choice", options: options(choices), rows, ...suggested(sheets, choices) }];
  };
  const asks = {
    branchCode: () => (refs.onlyBranch === undefined ? ask("branchCode", refs.branches) : []),
    categoryCode: () => ask("categoryCode", refs.categories),
    paymentMethod: () => ask("paymentMethod", PAYMENT_METHODS),
  };
  return fields.flatMap((field) => asks[field]());
}

/** The payload of `record-expense` v3. Its litres are the caller's. */
export function expensePayload(values: FieldValues, recordId: string, refs: ExpenseRefs): Record<string, unknown> {
  const amountMinor = amountOf(values);
  const back = cameBack(values) !== undefined;
  const assetId = vehicleNamed(refs.fleet, text(values, "vehicle"))?.id;
  const supplier = text(values, "supplier");
  const supplierId = back || supplier === undefined ? undefined : refs.suppliers.get(plain(supplier));
  return {
    entryId: recordId,
    branchCode: values["branchCode"],
    categoryCode: back ? values["incomeCategory"] : values["categoryCode"],
    economicDate: values["economicDate"],
    amountMinor,
    paymentMethod: values["paymentMethod"],
    ...(supplierId === undefined ? (supplier === undefined ? {} : { counterpartyName: supplier }) : { supplierId }),
    ...(values["sourceReference"] === undefined ? {} : { sourceReference: values["sourceReference"] }),
    ...(values["description"] === undefined ? {} : { description: values["description"] }),
    postings: [{ ...(assetId === undefined ? {} : { assetId }), amountMinor }],
  };
}

/** The entries an import made, and the fields its sheets brought. */
export async function savedEntries(tx: TenantTx, workspaceId: string, importId: string) {
  const [row] = await tx
    .select({
      records: sql<number>`count(*)::int`,
      waiting: sql<number>`(count(*) filter (where ${financialEntries.status} = 'SUBMITTED'))::int`,
      // As the import saved them: an entry still waiting can be corrected afterwards.
      spent: sql<number>`coalesce(sum((${auditEvents.afterState}->>'amountMinor')::bigint) filter (where ${financialEntries.direction} = 'EXPENSE'), 0)::float8`,
      back: sql<number>`coalesce(sum((${auditEvents.afterState}->>'amountMinor')::bigint) filter (where ${financialEntries.direction} = 'REVENUE'), 0)::float8`,
      litres: sql<number>`coalesce(sum((${auditEvents.afterState}->>'litres')::numeric), 0)::float8`,
    })
    .from(financialEntries)
    .innerJoin(commands, and(eq(commands.workspaceId, financialEntries.workspaceId), eq(commands.id, financialEntries.createdByCommandId)))
    .innerJoin(
      auditEvents,
      and(eq(auditEvents.workspaceId, commands.workspaceId), eq(auditEvents.commandId, commands.id), eq(auditEvents.entityId, financialEntries.id)),
    )
    .innerJoin(importRows, and(eq(importRows.workspaceId, commands.workspaceId), eq(importRows.id, commands.importRowId)))
    .where(and(eq(financialEntries.workspaceId, workspaceId), eq(importRows.importId, importId), isNull(financialEntries.reversesEntryId)));
  const sheets = await tx
    .select({ columns: importSheets.columns })
    .from(importSheets)
    .where(and(eq(importSheets.workspaceId, workspaceId), eq(importSheets.importId, importId), eq(importSheets.included, true)));
  return { ...(row ?? { records: 0, waiting: 0, spent: 0, back: 0, litres: 0 }), fields: new Set(sheets.flatMap((sheet) => sheet.columns.map((column) => column.field))) };
}

export const expenseKind: ImportKind<ExpenseRefs> = {
  code: "EXPENSES",
  module: "FINANCE",
  roles: ["DIRECTOR", "ADMIN"],
  confirmRoles: ["DIRECTOR"],
  groupBy: ["categoryCode", "branchCode"],

  async load(tx, auth) {
    const kinds = await tx
      .select({ kind: categories.kind, code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
      .from(categories)
      .where(and(eq(categories.workspaceId, auth.workspaceId), eq(categories.active, true), inArray(categories.kind, ["EXPENSE_CATEGORY", "REVENUE_CATEGORY"])))
      .orderBy(asc(categories.labelFr));
    const choices = (kind: string): ImportChoice[] =>
      kinds
        .filter((row) => row.kind === kind && !(STOCK_ONLY_CATEGORY_CODES as readonly string[]).includes(row.code))
        .map(({ code, labelFr, labelEn }) => ({ code, labelFr, labelEn, names: kind === "EXPENSE_CATEGORY" ? (CATEGORY_WORDS[code] ?? []) : [] }));
    const scope = auth.branchScope;
    const entries = await tx
      .select({
        id: financialEntries.id,
        direction: financialEntries.direction,
        day: financialEntries.economicDate,
        amount: financialEntries.amountMinor,
        category: categories.code,
        reference: financialEntries.sourceReference,
        description: financialEntries.description,
        vehicles: sql<string[]>`coalesce(array_agg(distinct ${financialPostings.assetId}::text) filter (where ${financialPostings.assetId} is not null), '{}')`,
      })
      .from(financialEntries)
      .innerJoin(categories, and(eq(categories.workspaceId, financialEntries.workspaceId), eq(categories.id, financialEntries.categoryId)))
      .leftJoin(financialPostings, and(eq(financialPostings.workspaceId, financialEntries.workspaceId), eq(financialPostings.financialEntryId, financialEntries.id)))
      .where(
        and(
          eq(financialEntries.workspaceId, auth.workspaceId),
          eq(financialEntries.entryKind, "ORDINARY"),
          inArray(financialEntries.status, ["SUBMITTED", "POSTED"]),
          isNull(financialEntries.reversesEntryId),
          scope === "ALL" ? undefined : inArray(financialEntries.branchId, scope),
        ),
      )
      .groupBy(financialEntries.id, categories.code)
      .orderBy(asc(financialEntries.economicDate), asc(financialEntries.entryNumber));
    const closed = await tx
      .select({ code: postingPeriods.periodCode })
      .from(postingPeriods)
      .where(and(eq(postingPeriods.workspaceId, auth.workspaceId), eq(postingPeriods.status, "LOCKED")));
    const [company] = await tx.select({ locale: workspaces.defaultLocale }).from(workspaces).where(eq(workspaces.id, auth.workspaceId));
    return {
      ...(await loadBranches(tx, auth)),
      fleet: await loadFleet(tx, auth),
      categories: choices("EXPENSE_CATEGORY"),
      incomeCategories: choices("REVENUE_CATEGORY"),
      suppliers: await loadSuppliers(tx, auth),
      closedMonths: new Set(closed.map((period) => period.code)),
      entries: entries.map((entry) => ({ ...entry, amount: Number(entry.amount) })),
      english: company?.locale.startsWith("en") === true,
    };
  },

  fields: fieldsOf,
  questions: (input) => entryQuestions(input, ["branchCode", "categoryCode", "paymentMethod"]),
  // In this order: money that is in the file twice is not asked about again as a repeat or an unknown vehicle.
  sets: [fuelTwice, fuelByMonth, alreadyRecorded, repeats, refunds, unknownVehicles],

  complete(input, context, row) {
    const { refs, answers, matched } = context;
    const values: Record<string, string | number> = { ...input };
    const issues: RowIssue[] = [];
    const notes: RowNote[] = [];

    if (values["refund"] === 0) delete values["refund"];
    if (values["amountMinor"] === 0 && values["refund"] !== undefined) delete values["amountMinor"];
    if (values["amountMinor"] === 0) issues.push({ field: "amountMinor", code: "OUT_OF_RANGE" });
    if (values["amountMinor"] !== undefined && values["refund"] !== undefined) issues.push({ field: "refund", code: "TWO_AMOUNTS" });
    // A file with a column for what came back has one total for it.
    if (matched.has("refund") && Number(values["amountMinor"]) < 0 && values["refund"] === undefined) {
      values["refund"] = -Number(values["amountMinor"]);
      delete values["amountMinor"];
    }

    const back = cameBack(values) !== undefined;
    const notNeeded = values["refund"] !== undefined ? ["amountMinor"] : row.unread.has("refund") ? [] : ["refund"];
    if (back) {
      notNeeded.push("categoryCode");
      delete values["categoryCode"];
      const income = answers["refunds"];
      if (refs.incomeCategories.some((choice) => choice.code === income)) values["incomeCategory"] = String(income);
      else if (income !== undefined) issues.push({ code: "NO_INCOME_CATEGORY" });
    }

    for (const field of ["branchCode", "categoryCode", "paymentMethod"]) {
      if (row.unread.has(field) || notNeeded.includes(field)) continue;
      const answer = answers[field] ?? (field === "branchCode" ? refs.onlyBranch : undefined);
      if (answer !== undefined) values[field] ??= answer;
    }

    const words = row.original["categoryCode"]?.replace(/\s+/g, " ").trim();
    if (words !== undefined && words !== "") values["description"] ??= words;

    settleNamedVehicle(values, context, issues, notes);
    issues.push(...entryIssues(values, refs));
    return { values, issues, notNeeded, notes };
  },

  // Equal rows are often two real expenses, so `repeats` asks and nothing is settled alone.
  keys: () => [],
  existing: () => undefined,

  plan(values, recordId, { refs }) {
    const back = cameBack(values) !== undefined;
    return [{ name: back ? "record-revenue" : "record-expense", version: back ? 1 : 3, payload: expensePayload(values, recordId, refs) }];
  },

  // What came back has no expense category to count it under.
  groupsOf: (values) => [
    { ...(values["categoryCode"] === undefined ? {} : { categoryCode: String(values["categoryCode"]) }), branchCode: String(values["branchCode"] ?? "") },
  ],

  async saved(tx, workspaceId, importId) {
    const { records, spent, back, fields } = await savedEntries(tx, workspaceId, importId);
    return { records, totals: fields.has("refund") ? { amountMinor: spent, refund: back } : { amountMinor: spent - back } };
  },
};

registerImportKind(expenseKind);
