import type { Cell, SheetRow } from "./file/cell.js";
import type { FieldValues, ImportField, ImportKind, ImportQuestion, KindContext, RowIssue, RowPlace } from "./kind.js";
import { datesAbove, notARecord, type LeftOutReason, type SheetColumn } from "./layout.js";
import {
  cellText,
  dateOrder,
  parseAmount,
  parseDate,
  parseDecimal,
  parseDistance,
  parseWhole,
  plain,
  type DateOrder,
  type Parsed,
} from "./values.js";

export interface EvaluatedSheetInput {
  position: number;
  name: string;
  hidden: boolean;
  included: boolean;
  headerLine: number | null;
  columns: readonly SheetColumn[];
}

export interface EvaluatedRowInput extends SheetRow {
  id: string;
  sheet: number;
  /** What the person typed, by field. Null empties the cell. */
  corrections: Readonly<Record<string, string | null>>;
  decision: "IMPORT" | "SKIP" | null;
  /** The id its record has or will have, once a run was confirmed. */
  recordId?: string;
  /** Every command of its plan is saved. */
  saved?: boolean;
}

export type RowState =
  /** Goes in when the person confirms. */
  | "READY"
  | "TO_FIX"
  | "EXISTING"
  | "LEFT_OUT"
  | "SAVED";

export interface EvaluatedRow {
  id: string;
  sheet: number;
  line: number;
  hidden: boolean;
  state: RowState;
  /** Why it is left out. */
  reason?: LeftOutReason | "REPEAT" | "HIDDEN" | "BY_CHOICE";
  /** The line it repeats. */
  repeats?: RowPlace;
  /** The vehicle, supplier… that is already there. */
  existingId?: string;
  /** What the file said, corrections aside. */
  original: Readonly<Record<string, string>>;
  values: FieldValues;
  corrected: readonly string[];
  issues: readonly RowIssue[];
}

export interface Evaluation {
  rows: readonly EvaluatedRow[];
  questions: readonly (ImportQuestion & { answer?: string })[];
  counts: { total: number; ready: number; toFix: number; existing: number; leftOut: number; saved: number };
  totals: readonly FieldTotal[];
  /** Blank lines between the header and the last row, by the file's own numbering. */
  blankLines: number;
}

/** How many rows, and the first of them. */
export interface NamedRows {
  rows: number;
  lines: RowPlace[];
}

export interface FieldTotal {
  field: string;
  /** Every record row of the file, whatever becomes of it. */
  file: number;
  ready: number;
  toFix: number;
  existing: number;
  leftOut: number;
  saved: number;
  /** Written in the file's own TOTAL row. A check, never a record. */
  printed?: number;
  /** The rows whose amounts are not in the total, by what became of them. */
  outside: { toFix: NamedRows; existing: NamedRows; leftOut: NamedRows };
  /**
   * How many amounts are typed as text, which a sum in Excel passes over. Only
   * set when they make up the whole gap between `printed` and `file`.
   */
  asText?: number;
  /** Rows whose amount is missing or unreadable. */
  unknown: number;
}

/** A row its own commands would refuse, found by asking them before the person confirms. */
export type Refusal = "APPROVAL_RULE" | "NOT_ACCEPTED";

interface Draft {
  input: EvaluatedRowInput;
  original: Record<string, string>;
  values: FieldValues;
  issues: RowIssue[];
  /** The record that is already there, or what stands in the way of a new one. */
  existing: { recordId: string } | RowIssue | undefined;
  row?: EvaluatedRow;
}

const TO_LEAVE_OUT = "LEAVE_OUT";
const LINES_NAMED = 5;
const WORDS_NAMED = 3;
const TO_COPY = "COPY";

function questionCode(sheet: number, column: number): string {
  return `date-order.${sheet}.${column}`;
}

function fillDownCode(sheet: number, column: number): string {
  return `fill-down.${sheet}.${column}`;
}

function withCopies(row: EvaluatedRowInput, groups: readonly { column: SheetColumn; below: ReadonlyMap<string, Cell> }[]): (Cell | null)[] {
  const cells = [...row.cells];
  for (const { column, below } of groups) {
    const above = below.get(row.id);
    if (above !== undefined) cells[column.index] = above;
  }
  return cells;
}

/**
 * Everything the screens show and the confirmation relies on, worked out again
 * from the file, the matches, the answers and the corrections each time. No
 * verdict is stored, so none can be out of date.
 */
export function evaluateImport<Refs>(input: {
  kind: ImportKind<Refs>;
  refs: Refs;
  sheets: readonly EvaluatedSheetInput[];
  rows: readonly EvaluatedRowInput[];
  answers: Readonly<Record<string, string>>;
  today: string;
  timezone: string;
  refused?: ReadonlyMap<string, Refusal>;
}): Evaluation & { context: KindContext<Refs> } {
  const { kind, refs, answers, today, timezone, refused } = input;
  const fields = new Map(kind.fields(refs).map((field) => [field.code, field]));
  const sheets = input.sheets.filter((sheet) => sheet.included && sheet.headerLine !== null);
  const matched = new Set(sheets.flatMap((sheet) => sheet.columns.flatMap((column) => (column.field === null ? [] : [column.field]))));
  const context: KindContext<Refs> = { refs, matched, answers, today, timezone };

  const questions: ImportQuestion[] = [];
  const drafts: Draft[] = [];
  const evaluated: EvaluatedRow[] = [];
  const printed = new Map<string, number>();
  const titleDates: string[] = [];
  let blankLines = 0;
  const typedAsText = new Set<string>();
  const hiddenRows: (RowPlace & { words: string })[] = [];
  const goneRows: (RowPlace & { words: string })[] = [];
  const named = (row: EvaluatedRowInput, original: Readonly<Record<string, string>>) => ({
    ...placeOf(row),
    words: [...fields.keys()].flatMap((code) => original[code]?.trim() || []).slice(0, WORDS_NAMED).join(", "),
  });

  for (const sheet of sheets) {
    const all = input.rows.filter((row) => row.sheet === sheet.position).sort((left, right) => left.line - right.line);
    const headerLine = sheet.headerLine ?? 0;
    const header = all.find((row) => row.line === headerLine)?.cells ?? [];
    titleDates.push(...datesAbove(all, headerLine).filter((date) => date <= today));
    const below = all.filter((row) => row.line > headerLine);
    blankLines += (below.at(-1)?.line ?? headerLine) - headerLine - below.length;
    const known = sheet.columns.flatMap((column) => {
      const field = column.field === null ? undefined : fields.get(column.field);
      return field === undefined ? [] : [{ column, field }];
    });

    const records: EvaluatedRowInput[] = [];
    const groups = known.filter(({ field }) => field.fillsDown === true).map((own) => ({ ...own, below: new Map<string, Cell>(), last: null as Cell | null }));
    for (const row of below) {
      const reason = row.decision === "IMPORT" ? undefined : notARecord(row.cells, header, sheet.columns);
      if (reason === undefined) {
        records.push(row);
        for (const group of groups) {
          const own = row.cells[group.column.index];
          if (own != null) group.last = own;
          else if (group.last !== null && row.corrections[group.field.code] === undefined) group.below.set(row.id, group.last);
        }
        continue;
      }
      if (reason === "TOTAL") {
        for (const group of groups) group.last = null;
        for (const { column, field } of known) {
          const cell = row.cells[column.index];
          if (field.type !== "amount" || cell == null) continue;
          const amount = parseAmount(cell);
          // The last total of a sheet is its grand total; subtotals come before it.
          if (amount.ok) printed.set(`${sheet.position}.${field.code}`, amount.value);
        }
      }
      evaluated.push(leftOut(row, reason, originalTexts(row.cells, known)));
    }

    const orders = new Map<number, DateOrder | "ASK" | undefined>();
    const twoWays: KnownColumn[] = [];
    for (const { column, field } of known) {
      if (field.type !== "date") continue;
      const settled = dateOrder(records.flatMap((row) => row.cells[column.index] ?? []), today);
      if (settled !== "ASK") {
        orders.set(column.index, settled);
        continue;
      }
      const answer = answers[questionCode(sheet.position, column.index)];
      orders.set(column.index, answer === "DMY" || answer === "MDY" ? answer : "ASK");
      twoWays.push({ column, field });
    }

    const copied = groups.filter((group) => answers[fillDownCode(sheet.position, group.column.index)] === TO_COPY);
    const fresh: EvaluatedRowInput[] = [];
    for (const row of records) {
      const original = originalTexts(row.cells, known);
      for (const { column, field } of known) {
        if (field.type === "amount" && field.derived !== true && row.cells[column.index]?.kind === "text" && row.corrections[field.code] === undefined) {
          typedAsText.add(`${row.id}.${field.code}`);
        }
      }
      if (row.decision === "SKIP") {
        evaluated.push({ ...leftOut(row, "BY_CHOICE", original), values: readRow(row, known, orders, fields, today).values });
        continue;
      }
      const read = readRow({ ...row, cells: withCopies(row, copied) }, known, orders, fields, today);
      const unread = new Set(read.issues.flatMap((issue) => issue.field ?? []));
      const completed = kind.complete(read.values, context, {
        sheet,
        original,
        unread,
        corrected: new Set(Object.keys(row.corrections)),
      });
      const issues = [...read.issues, ...completed.issues.filter((issue) => issue.field === undefined || !unread.has(issue.field))];
      const existing = row.saved === true ? undefined : kind.existing(completed.values, refs, row.recordId);
      const draft: Draft = { input: row, original, values: completed.values, issues, existing };
      // Nothing is asked about a record that is already in ROUTIQ: no answer would change it.
      if (isExisting(existing)) {
        drafts.push(draft);
        continue;
      }
      if (row.hidden && row.saved !== true) {
        hiddenRows.push(named(row, original));
        if (row.decision !== "IMPORT" && answers["hidden-rows"] === TO_LEAVE_OUT) {
          evaluated.push({ ...leftOut(row, "HIDDEN", original), values: read.values });
          continue;
        }
      }
      if (row.saved !== true && kind.gone?.(row.cells.flatMap((cell) => (cell === null ? [] : cellText(cell)))) === true) {
        goneRows.push(named(row, original));
        if (row.decision !== "IMPORT" && answers["gone-rows"] === TO_LEAVE_OUT) {
          evaluated.push({ ...leftOut(row, "BY_CHOICE", original), values: read.values });
          continue;
        }
      }
      fresh.push(row);
      drafts.push(draft);
    }

    for (const { column, below: under } of groups) {
      const rows = fresh.filter((row) => under.has(row.id)).length;
      if (rows === 0) continue;
      questions.push({
        code: fillDownCode(sheet.position, column.index),
        type: "choice",
        options: [{ code: TO_COPY }, { code: "LEAVE_EMPTY" }],
        rows,
        heading: column.heading,
      });
    }
    for (const { column } of twoWays) {
      const rows = fresh.filter((row) => row.cells[column.index]?.kind === "text").length;
      if (rows === 0) continue;
      questions.push({
        code: questionCode(sheet.position, column.index),
        type: "choice",
        options: [{ code: "DMY" }, { code: "MDY" }],
        rows,
        heading: column.heading,
      });
    }
  }

  for (const [code, about] of [["gone-rows", goneRows], ["hidden-rows", hiddenRows]] as const) {
    if (about.length === 0) continue;
    questions.unshift({
      code,
      type: "choice",
      options: [{ code: "INCLUDE" }, { code: TO_LEAVE_OUT }],
      rows: about.length,
      about: about.slice(0, LINES_NAMED),
    });
  }
  const asked = drafts.filter((draft) => !isExisting(draft.existing));
  if (asked.length > 0) {
    const from = sheets.map(({ position, name }) => ({ position, name, rows: asked.filter((draft) => draft.input.sheet === position).length }));
    questions.push(...kind.questions({ ...context, rows: asked.map((draft) => draft.values), titleDates: [...new Set(titleDates)], sheets: from.filter((sheet) => sheet.rows > 0) }));
  }
  const open = questions.filter((question) => !isAnswer(question, answers[question.code], today));

  for (const draft of drafts) requireFields(draft, fields.values(), open);
  settleRepeats(drafts, kind);
  settleShared(drafts, kind);
  for (const draft of drafts) evaluated.push(draft.row ?? settle(draft, refused?.get(draft.input.id)));
  evaluated.sort((left, right) => left.sheet - right.sheet || left.line - right.line);

  const records = evaluated.filter(isRecord);
  const count = (state: RowState) => records.filter((row) => row.state === state).length;
  return {
    context,
    rows: evaluated,
    questions: questions.map((question) => {
      const answer = answers[question.code];
      return isAnswer(question, answer, today) && answer !== undefined ? { ...question, answer } : question;
    }),
    counts: {
      total: records.length,
      ready: count("READY"),
      toFix: count("TO_FIX"),
      existing: count("EXISTING"),
      leftOut: count("LEFT_OUT"),
      saved: count("SAVED"),
    },
    totals: [...fields.values()]
      .filter((field) => field.type === "amount" && field.each !== true && (field.derived === true || matched.has(field.code)))
      .map((field) => totalOf(field.code, records, printed, typedAsText)),
    blankLines,
  };
}

/** Totals, footnotes and repeated headers are lines of the sheet, not records of the company. */
export function isRecord(row: EvaluatedRow): boolean {
  return !(row.state === "LEFT_OUT" && ["TOTAL", "NOTE", "HEADER_AGAIN", "EMPTY"].includes(row.reason ?? ""));
}

export function isAnswer(question: ImportQuestion, answer: string | undefined, today: string): boolean {
  if (answer === undefined) return false;
  if (question.type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(answer) && answer <= today;
  return question.options?.some((option) => option.code === answer) ?? false;
}

function placeOf({ sheet, line }: RowPlace): RowPlace {
  return { sheet, line };
}

function leftOut(row: EvaluatedRowInput, reason: EvaluatedRow["reason"], original: Record<string, string>): EvaluatedRow {
  return {
    id: row.id,
    sheet: row.sheet,
    line: row.line,
    hidden: row.hidden,
    state: "LEFT_OUT",
    ...(reason === undefined ? {} : { reason }),
    original,
    values: {},
    corrected: [],
    issues: [],
  };
}

type KnownColumn = { column: SheetColumn; field: ImportField };

function originalTexts(cells: readonly (Cell | null)[], known: readonly KnownColumn[]): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const { column, field } of known) {
    const cell = cells[column.index];
    if (cell != null) texts[field.code] = cellText(cell);
  }
  return texts;
}

function readRow(
  row: EvaluatedRowInput,
  known: readonly KnownColumn[],
  orders: ReadonlyMap<number, DateOrder | "ASK" | undefined>,
  fields: ReadonlyMap<string, ImportField>,
  today: string,
): { values: Record<string, string | number>; issues: RowIssue[] } {
  const cells = new Map<string, { cell: Cell; order: DateOrder | "ASK" | undefined }>();
  for (const { column, field } of known) {
    const cell = row.cells[column.index];
    if (cell != null) cells.set(field.code, { cell, order: orders.get(column.index) });
  }
  for (const [code, correction] of Object.entries(row.corrections)) {
    if (correction === null) cells.delete(code);
    // The form sends dates as YYYY-MM-DD, and a typed date is day first.
    else cells.set(code, { cell: { kind: "text", text: correction }, order: "DMY" });
  }

  const values: Record<string, string | number> = {};
  const issues: RowIssue[] = [];
  for (const [code, { cell, order }] of cells) {
    const field = fields.get(code);
    if (field === undefined || field.derived === true) continue;
    const parsed = readCell(field, cell, order, today);
    if (parsed.ok) values[code] = parsed.value;
    else {
      const suggestion = parsed.problem === "UNKNOWN_CHOICE" ? suggestChoice(field, cellText(cell)) : undefined;
      issues.push({ field: code, code: parsed.problem, ...(suggestion === undefined ? {} : { suggestion }) });
    }
  }
  return { values, issues };
}

function readCell(field: ImportField, cell: Cell, order: DateOrder | "ASK" | undefined, today: string): Parsed<string | number> {
  switch (field.type) {
    case "text": {
      if (cell.kind === "error") return { ok: false, problem: "SPREADSHEET_ERROR" };
      if (cell.kind === "uncalculated") return { ok: false, problem: "NOT_CALCULATED" };
      const text = cellText(cell).replace(/\s+/g, " ").trim();
      return field.maxLength !== undefined && text.length > field.maxLength ? { ok: false, problem: "TOO_LONG" } : { ok: true, value: text };
    }
    case "choice": {
      const choice = findChoice(field, cellText(cell));
      return choice === undefined ? { ok: false, problem: "UNKNOWN_CHOICE" } : { ok: true, value: choice };
    }
    case "date": {
      const parsed = parseDate(cell, order, today);
      return parsed.ok && field.past === true && parsed.value > today ? { ok: false, problem: "IN_THE_FUTURE" } : parsed;
    }
    case "amount":
      return inRange(parseAmount(cell), field);
    case "distance":
      return parseDistance(cell);
    case "whole":
    case "year":
      return inRange(parseWhole(cell, field.unit), field);
    case "decimal":
      return inRange(parseDecimal(cell), field);
  }
}

function inRange(parsed: Parsed<number>, field: ImportField): Parsed<number> {
  if (!parsed.ok) return parsed;
  const low = field.min !== undefined && parsed.value < field.min;
  const high = field.max !== undefined && parsed.value > field.max;
  return low || high ? { ok: false, problem: "OUT_OF_RANGE" } : parsed;
}

function choiceNames(choice: NonNullable<ImportField["choices"]>[number]): string[] {
  return [choice.code, choice.labelFr, choice.labelEn, ...(choice.names ?? [])].map(plain);
}

function findChoice(field: ImportField, text: string): string | undefined {
  const words = plain(text);
  return field.choices?.find((choice) => choiceNames(choice).includes(words))?.code;
}

/** "camion benne" holds "Camion": a good guess to offer, and still a question. */
function suggestChoice(field: ImportField, text: string): string | undefined {
  const words = ` ${plain(text)} `;
  const found = field.choices?.filter((choice) => choiceNames(choice).some((name) => name.length >= 3 && words.includes(` ${name} `))) ?? [];
  return found.length === 1 ? found[0]?.code : undefined;
}

/** A missing value the person has yet to answer for the whole file is one question, not one per row. */
function requireFields(draft: Draft, fields: Iterable<ImportField>, open: readonly ImportQuestion[]): void {
  const asked = new Set(open.map((question) => question.code));
  if (asked.has("asset-code")) asked.add("assetCode");
  for (const field of fields) {
    if (field.required !== true || draft.values[field.code] !== undefined) continue;
    if (asked.has(field.code) || asked.has(`${field.code}.${draft.input.sheet}`)) continue;
    if (draft.issues.some((issue) => issue.field === field.code)) continue;
    draft.issues.push({ field: field.code, code: "REQUIRED" });
  }
}

/**
 * The first of two equal rows stands for both. Two rows for one record that
 * say different things are a question on the later one.
 */
function settleRepeats<Refs>(drafts: readonly Draft[], kind: ImportKind<Refs>): void {
  const firsts = new Map<string, Draft>();
  for (const draft of drafts) {
    const keys = kind.keys(draft.values);
    const first = keys.map((key) => firsts.get(key)).find((candidate) => candidate !== undefined);
    if (first === undefined) {
      for (const key of keys) firsts.set(key, draft);
      continue;
    }
    if (draft.input.saved === true) continue;
    if (sameRecord(first, draft)) {
      draft.row = { ...leftOut(draft.input, "REPEAT", draft.original), repeats: placeOf(first.input), values: draft.values };
    } else {
      draft.issues.push({ code: "REPEAT_DIFFERS", other: placeOf(first.input) });
    }
  }
}

/** Rows that need one record between them must describe it alike. */
function settleShared<Refs>(drafts: readonly Draft[], kind: ImportKind<Refs>): void {
  const firsts = new Map<string, Draft>();
  for (const draft of drafts) {
    if (draft.row !== undefined || draft.input.saved === true || isExisting(draft.existing)) continue;
    const shared = kind.shared?.(draft.values);
    if (shared === undefined) continue;
    const first = firsts.get(shared.key);
    if (first === undefined) {
      firsts.set(shared.key, draft);
      continue;
    }
    const differs = shared.alike.filter((field) => {
      const [one, other] = [first.values[field], draft.values[field]];
      return one !== undefined && other !== undefined && one !== other;
    });
    for (const field of differs) draft.issues.push({ field, code: "DIFFERS_FROM_LINE", other: placeOf(first.input) });
    if (shared.only && draft.issues.length === 0) {
      draft.row = { ...leftOut(draft.input, "REPEAT", draft.original), repeats: placeOf(first.input), values: draft.values };
    }
  }
}

/** Two rows that ask the same question about the same words are as equal as two that ask none. */
function sameRecord(first: Draft, second: Draft): boolean {
  const open = (draft: Draft) => draft.issues.map((issue) => `${issue.field}:${issue.code}:${plain(draft.original[issue.field ?? ""] ?? "")}`).sort();
  const [left, right] = [open(first), open(second)];
  if (left.length !== right.length || left.some((issue, index) => issue !== right[index])) return false;
  const keys = new Set([...Object.keys(first.values), ...Object.keys(second.values)]);
  return [...keys].every((key) => {
    const [one, other] = [first.values[key], second.values[key]];
    return typeof one === "string" && typeof other === "string" ? plain(one) === plain(other) : one === other;
  });
}

function isExisting(existing: Draft["existing"]): existing is { recordId: string } {
  return existing !== undefined && "recordId" in existing;
}

function settle(draft: Draft, refusal: Refusal | undefined): EvaluatedRow {
  const { input, existing } = draft;
  const base = {
    id: input.id,
    sheet: input.sheet,
    line: input.line,
    hidden: input.hidden,
    original: draft.original,
    values: draft.values,
    corrected: Object.keys(input.corrections),
  };
  if (input.saved === true) return { ...base, state: "SAVED", issues: [] };
  if (isExisting(existing)) {
    return { ...base, state: "EXISTING", existingId: existing.recordId, issues: [] };
  }
  const issues = existing === undefined ? [...draft.issues] : [...draft.issues, existing];
  if (issues.length === 0 && refusal !== undefined) issues.push({ code: refusal });
  return { ...base, state: issues.length > 0 ? "TO_FIX" : "READY", issues };
}

function totalOf(
  field: string,
  records: readonly EvaluatedRow[],
  printed: ReadonlyMap<string, number>,
  typedAsText: ReadonlySet<string>,
): FieldTotal {
  const sum = (state?: RowState) =>
    records.reduce((total, row) => {
      const value = row.values[field];
      return typeof value === "number" && (state === undefined || row.state === state) ? total + value : total;
    }, 0);
  const printedValues = [...printed].filter(([key]) => key.endsWith(`.${field}`)).map(([, value]) => value);
  const rowsOf = (state: RowState): NamedRows => {
    const own = records.filter((row) => row.state === state && Boolean(row.values[field]));
    return { rows: own.length, lines: own.slice(0, LINES_NAMED).map(placeOf) };
  };
  const file = sum();
  const printedTotal = printedValues.length === 0 ? undefined : printedValues.reduce((total, value) => total + value, 0);
  const asText = records.filter((row) => typeof row.values[field] === "number" && typedAsText.has(`${row.id}.${field}`));
  const textAmount = asText.reduce((total, row) => total + Number(row.values[field]), 0);
  return {
    field,
    file,
    ready: sum("READY"),
    toFix: sum("TO_FIX"),
    existing: sum("EXISTING"),
    leftOut: sum("LEFT_OUT"),
    saved: sum("SAVED"),
    ...(printedTotal === undefined ? {} : { printed: printedTotal }),
    outside: { toFix: rowsOf("TO_FIX"), existing: rowsOf("EXISTING"), leftOut: rowsOf("LEFT_OUT") },
    ...(printedTotal !== undefined && textAmount > 0 && textAmount === file - printedTotal ? { asText: asText.length } : {}),
    unknown: records.filter((row) => row.values[field] === undefined).length,
  };
}
