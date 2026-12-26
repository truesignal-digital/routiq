import { createHash } from "node:crypto";
import type { Cell, SheetRow } from "./file/cell.js";
import type { AddsToRecord, ExistingRecord, FieldValues, ImportField, ImportKind, ImportQuestion, JudgedRow, KindContext, RowGroup, RowInWords, RowIssue, RowNote, RowPlace } from "./kind.js";
import { datesAbove, notARecord, type LeftOutReason, type SheetColumn } from "./layout.js";
import { amountInFile, LINES_NAMED, totalOf, type CellAmount, type FieldTotal } from "./totals.js";
import {
  cellText,
  dateOrder,
  parseAmount,
  parseDate,
  parseDecimal,
  parseDistance,
  parseSignedAmount,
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
  /** Out only because of an answer, so the person can bring it back by itself. */
  leftOutBy?: LeftOutBy;
  /** What the file said, corrections aside. */
  original: Readonly<Record<string, string>>;
  values: FieldValues;
  corrected: readonly string[];
  issues: readonly RowIssue[];
  /** What the person may want to know about the row. It stops nothing. */
  notes: readonly RowNote[];
  /** Fields the row does without, so nothing is missing there. */
  without?: ReadonlySet<string>;
}

export interface Evaluation {
  rows: readonly EvaluatedRow[];
  /** The fields that take the value above their empty cell, by row. */
  copied: ReadonlyMap<string, ReadonlySet<string>>;
  questions: readonly (ImportQuestion & { answer?: string })[];
  /** For each question about a set of rows: those rows by id, each with what a decision about it covers. */
  asked: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  counts: { total: number; ready: number; toFix: number; existing: number; leftOut: number; saved: number };
  totals: readonly FieldTotal[];
  /** Blank lines between the header and the last row, by the file's own numbering. */
  blankLines: number;
}

/** A row its own commands would refuse, found by asking them before the person confirms. */
export type Refusal = "APPROVAL_RULE" | "NOT_ACCEPTED";

interface Draft {
  input: EvaluatedRowInput;
  group: RowGroup;
  original: Record<string, string>;
  values: FieldValues;
  issues: RowIssue[];
  /** The record that is already there, or what stands in the way of a new one. */
  existing: ExistingRecord | AddsToRecord | RowIssue | undefined;
  notes: RowNote[];
  notNeeded: ReadonlySet<string>;
  leftOutBy?: LeftOutBy;
  row?: EvaluatedRow;
}

/**
 * `rows` is what the person decided about: each row as "sheet.line", and what
 * it was compared with as "sheet.line=…". A row that joins later, or that is
 * compared with one more expense somebody recorded since, was never decided on.
 * Beside an answer that leaves out, they are the rows brought back one by one.
 */
export type GivenAnswer = string | { answer: string; rows: readonly string[] };

/** The question whose answer keeps a row out, and what the row was compared with: sent back to bring in this row alone. */
interface LeftOutBy {
  question: string;
  seen: string;
}

export function plainAnswers(given: Readonly<Record<string, GivenAnswer>>): Record<string, string> {
  return Object.fromEntries(Object.entries(given).map(([code, one]) => [code, typeof one === "string" ? one : one.answer]));
}

export const TO_LEAVE_OUT = "LEAVE_OUT";
const CELLS_NAMED = 3;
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
  answers: Readonly<Record<string, GivenAnswer>>;
  today: string;
  timezone: string;
  refused?: ReadonlyMap<string, Refusal>;
}): Evaluation & { context: KindContext<Refs> } {
  const { kind, refs, today, timezone, refused } = input;
  const answers = plainAnswers(input.answers);
  const fields = new Map(kind.fields(refs).map((field) => [field.code, field]));
  const sheets = input.sheets.filter((sheet) => sheet.included && sheet.headerLine !== null);
  const matched = new Set(sheets.flatMap((sheet) => sheet.columns.flatMap((column) => (column.field === null ? [] : [column.field]))));
  const context: KindContext<Refs> = { refs, matched, answers, today, timezone };

  const questions: ImportQuestion[] = [];
  const drafts: Draft[] = [];
  const evaluated: EvaluatedRow[] = [];
  const printed = new Map<string, Map<number, CellAmount>>();
  const inFile = new Map<string, Map<string, CellAmount>>();
  const titleDates: string[] = [];
  let blankLines = 0;
  const hiddenRows: RowInWords[] = [];
  const goneRows: RowInWords[] = [];
  const named = (row: EvaluatedRowInput, original: Readonly<Record<string, string>>, many = CELLS_NAMED): RowInWords => ({
    ...placeOf(row),
    cells: [...fields.keys()]
      .map((field) => ({ field, text: original[field]?.trim() ?? "" }))
      .filter(({ text }) => text !== "")
      .slice(0, many),
  });

  const copies = new Map<string, ReadonlySet<string>>();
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
    const wholeSheet: RowGroup = { code: String(sheet.position), heading: sheet.name };
    const under = new Map<string, RowGroup>();
    let group = wholeSheet;
    const downwards = known.filter(({ field }) => field.fillsDown === true).map((own) => ({ ...own, below: new Map<string, Cell>(), last: null as Cell | null }));
    for (const row of below) {
      const reason = row.decision === "IMPORT" ? undefined : notARecord(row.cells, header, sheet.columns);
      if (reason === undefined) {
        records.push(row);
        under.set(row.id, group);
        for (const copy of downwards) {
          const own = row.cells[copy.column.index];
          if (own != null) copy.last = own;
          else if (copy.last !== null) copy.below.set(row.id, copy.last);
        }
        continue;
      }
      if (reason === "NOTE") group = headingOf(row) ?? group;
      if (reason === "TOTAL") {
        group = wholeSheet;
        for (const copy of downwards) copy.last = null;
        for (const { column, field } of known) {
          const cell = row.cells[column.index];
          if (field.type !== "amount" || cell == null) continue;
          const amount = amountInFile(cell);
          // The last total of a sheet is its grand total; subtotals come before it.
          if (amount !== undefined) keep(printed, field.code, sheet.position, amount);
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

    const copied = downwards.filter((copy) => answers[fillDownCode(sheet.position, copy.column.index)] === TO_COPY);
    for (const { field, below: filled } of copied) {
      for (const id of filled.keys()) copies.set(id, new Set(copies.get(id)).add(field.code));
    }
    const fresh: EvaluatedRowInput[] = [];
    for (const row of records) {
      const original = originalTexts(row.cells, known);
      for (const { column, field } of known) {
        const amount = field.type === "amount" && field.each !== true ? amountInFile(row.cells[column.index]) : undefined;
        if (amount !== undefined) keep(inFile, field.code, row.id, amount);
      }
      const read = readRow({ ...row, cells: withCopies(row, copied) }, known, orders, fields, today);
      const unread = new Set(read.issues.flatMap((issue) => issue.field ?? []));
      const standsUnder = under.get(row.id) ?? wholeSheet;
      const completed = kind.complete(read.values, context, {
        sheet,
        group: standsUnder,
        original,
        unread,
        corrected: new Set(Object.keys(row.corrections)),
      });
      const notNeeded = new Set(completed.notNeeded);
      if (row.decision === "SKIP") {
        evaluated.push({ ...leftOut(row, "BY_CHOICE", original), values: readRow(row, known, orders, fields, today).values, without: notNeeded });
        continue;
      }
      const issues = [
        ...read.issues.filter((issue) => issue.field === undefined || !notNeeded.has(issue.field)),
        ...completed.issues.filter((issue) => issue.field === undefined || !unread.has(issue.field)),
      ];
      const existing = row.saved === true ? undefined : kind.existing(completed.values, refs, row.recordId);
      const draft: Draft = { input: row, group: standsUnder, original, values: completed.values, issues, existing, notNeeded, notes: [...notesOn(row, known, completed.values, existing), ...(completed.notes ?? [])] };
      // Nothing is asked about a record that is already in ROUTIQ: no answer would change it.
      if (isExisting(existing)) {
        drafts.push(draft);
        continue;
      }
      if (row.hidden && row.saved !== true) {
        hiddenRows.push(named(row, original));
        if (row.decision !== "IMPORT" && answers["hidden-rows"] === TO_LEAVE_OUT) {
          evaluated.push({ ...leftOut(row, "HIDDEN", original), values: read.values, without: notNeeded });
          continue;
        }
      }
      if (row.saved !== true && kind.gone?.(row.cells.flatMap((cell) => (cell === null ? [] : cellText(cell)))) === true) {
        goneRows.push(named(row, original));
        if (row.decision !== "IMPORT" && answers["gone-rows"] === TO_LEAVE_OUT) {
          evaluated.push({ ...leftOut(row, "BY_CHOICE", original), values: read.values, without: notNeeded });
          continue;
        }
      }
      fresh.push(row);
      drafts.push(draft);
    }

    for (const { column, field, below: filled } of downwards) {
      const rows = fresh.filter((row) => filled.has(row.id) && row.corrections[field.code] === undefined);
      if (rows.length === 0) continue;
      questions.push({
        code: fillDownCode(sheet.position, column.index),
        type: "choice",
        options: [{ code: TO_COPY }, { code: "LEAVE_EMPTY" }],
        rows: rows.length,
        heading: column.heading,
        about: rows.slice(0, LINES_NAMED).map((row) => named(row, originalTexts(row.cells, known))),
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
  const { questions: inSets, asked: askedInSets } = settleSets(drafts, kind, context, input.answers, sheets, ({ input: row, original }) => named(row, original, CELLS_NAMED + 1));
  const asked = drafts.filter((draft) => !isExisting(draft.existing) && draft.row === undefined);
  if (asked.length > 0) {
    const from = sheets.map(({ position, name }) => ({ position, name, rows: asked.filter((draft) => draft.input.sheet === position).length }));
    const groups = new Map<string, RowGroup & { rows: number }>();
    for (const { group } of asked) groups.set(group.code, { ...group, rows: (groups.get(group.code)?.rows ?? 0) + 1 });
    questions.push(
      ...kind.questions({
        ...context,
        rows: asked.map((draft) => draft.values),
        titleDates: [...new Set(titleDates)],
        sheets: from.filter((sheet) => sheet.rows > 0),
        groups: [...groups.values()],
        lacking: (field) => {
          const rows = asked.filter((draft) => isLacking(draft, field));
          return { rows: rows.length, sheets: from.filter(({ position }) => rows.some((draft) => draft.input.sheet === position)) };
        },
      }),
    );
  }
  questions.push(...inSets);
  const isSettled = (question: ImportQuestion) => question.changed === undefined && isAnswer(question, answers[question.code], today);
  const open = questions.filter((question) => !isSettled(question));

  for (const draft of drafts) requireFields(draft, fields.values(), open);
  settleRepeats(drafts, kind, sheets);
  settleShared(drafts, kind);
  for (const draft of drafts) evaluated.push(draft.row ?? settle(draft, refused?.get(draft.input.id)));
  evaluated.sort((left, right) => left.sheet - right.sheet || left.line - right.line);

  const records = evaluated.filter(isRecord);
  const count = (state: RowState) => records.filter((row) => row.state === state).length;
  return {
    context,
    rows: evaluated,
    copied: copies,
    asked: askedInSets,
    questions: questions.map((question) => {
      const answer = answers[question.code];
      return isSettled(question) && answer !== undefined ? { ...question, answer } : question;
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
      .map((field) => totalOf(field.code, records, { rows: inFile.get(field.code) ?? new Map(), printed: printed.get(field.code) ?? new Map() })),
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

/** The one cell of a line that holds nothing else. A lone number is no heading. */
function headingOf(row: EvaluatedRowInput): RowGroup | undefined {
  const cell = row.cells.find((candidate) => candidate !== null);
  return cell?.kind === "text" ? { code: `${row.sheet}.${row.line}`, heading: cell.text.trim() } : undefined;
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
    corrected: Object.keys(row.corrections),
    issues: [],
    notes: [],
  };
}

function keep<Key>(amounts: Map<string, Map<Key, CellAmount>>, field: string, key: Key, amount: CellAmount): void {
  const own = amounts.get(field) ?? new Map<Key, CellAmount>();
  amounts.set(field, own.set(key, amount));
}

function notesOn(row: EvaluatedRowInput, known: readonly KnownColumn[], values: FieldValues, existing: Draft["existing"]): RowNote[] {
  const notes: RowNote[] = [];
  // Once the person corrected the row, the file's own calculation is about other numbers.
  if (Object.keys(row.corrections).length === 0) {
    for (const { column, field } of known) {
      const own = field.derived === true ? amountInFile(row.cells[column.index])?.amount : undefined;
      if (own !== undefined && values[field.code] !== undefined && own !== values[field.code]) notes.push({ code: "FILE_SAYS", field: field.code, value: own });
    }
  }
  if (existing !== undefined && "differs" in existing) notes.push(...(existing.differs ?? []).map((differs) => ({ code: "RECORD_SAYS" as const, ...differs })));
  return notes;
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
      return inRange(field.signed === true ? parseSignedAmount(cell) : parseAmount(cell), field);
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

function isLacking({ input, original, notNeeded }: Draft, field: string): boolean {
  if (notNeeded.has(field)) return false;
  const typed = input.corrections[field];
  return typed === null || (typed === undefined && (original[field] ?? "").trim() === "");
}

function fingerprint(shown: unknown): string {
  return createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 16);
}

/** Asks the kind's own questions about several rows, and takes out what the person left out. */
function settleSets<Refs>(
  drafts: readonly Draft[],
  kind: ImportKind<Refs>,
  context: KindContext<Refs>,
  given: Readonly<Record<string, GivenAnswer>>,
  sheets: readonly EvaluatedSheetInput[],
  named: (draft: Draft) => RowInWords,
): { questions: ImportQuestion[]; asked: Map<string, ReadonlyMap<string, readonly string[]>> } {
  const ownRecordIds = new Set(drafts.flatMap(({ input }) => (input.saved === true && input.recordId !== undefined ? [input.recordId] : [])));
  const names = new Map(sheets.map(({ position, name }) => [position, { position, name }]));
  const questions: ImportQuestion[] = [];
  const asked = new Map<string, ReadonlyMap<string, readonly string[]>>();
  for (const find of kind.sets ?? []) {
    const left = new Map(
      drafts
        .filter((draft) => draft.row === undefined && !isExisting(draft.existing))
        .map((draft) => [draft.input.id, draft]),
    );
    const judged = [...left.values()].map(({ input, original, values }): JudgedRow => ({
      id: input.id,
      saved: input.saved === true,
      place: placeOf(input),
      sheet: names.get(input.sheet) ?? { position: input.sheet, name: "" },
      values,
      original,
    }));
    const set = find(judged, { ...context, ownRecordIds });
    const found = set?.rows.filter(({ id }) => left.get(id)?.input.saved !== true) ?? [];
    if (set === undefined || found.length === 0) continue;
    const { code, options = [{ code: "INCLUDE" }, { code: TO_LEAVE_OUT }], suggestion } = set;
    const members = found.flatMap(({ id }) => left.get(id) ?? []);
    const covers = new Map(
      found.flatMap(({ id, against = [] }) => {
        const draft = left.get(id);
        if (draft === undefined) return [];
        const row = `${draft.input.sheet}.${draft.input.line}`;
        return [[id, [row, ...against.map((other) => `${row}=${other}`)]] as const];
      }),
    );
    asked.set(code, covers);
    const before = given[code];
    const decided = before === undefined || typeof before === "string" ? undefined : new Set(before.rows);
    const isDecided = ({ input }: Draft) => decided === undefined || covers.get(input.id)?.every((one) => decided.has(one)) === true;
    const answer = context.answers[code];
    // What is left out stays out, also a row that joins: nothing goes in without a decision.
    const changed = answer === undefined || answer === TO_LEAVE_OUT ? [] : members.filter((draft) => !isDecided(draft));
    questions.push({
      code,
      type: "choice",
      options,
      ...(changed.length === 0 ? {} : { changed: changed.length }),
      seen: fingerprint([...covers.values()]),
      ...(suggestion === undefined ? {} : { suggestion }),
      rows: found.length,
      about: [...changed, ...members.filter((draft) => !changed.includes(draft))].slice(0, LINES_NAMED).map(named),
    });
    if (answer !== TO_LEAVE_OUT) continue;
    for (const { id, is } of found) {
      const draft = left.get(id);
      if (draft === undefined || (draft.input.decision === "IMPORT" && decided !== undefined && isDecided(draft))) continue;
      const leftOutBy = { question: code, seen: fingerprint([code, covers.get(id)]) };
      if (is !== undefined && "existing" in is) {
        draft.existing = is.existing;
        draft.leftOutBy = leftOutBy;
      } else {
        draft.row = {
          ...leftOut(draft.input, is === undefined ? "BY_CHOICE" : "REPEAT", draft.original),
          ...(is === undefined ? {} : { repeats: is.repeats }),
          leftOutBy,
          values: draft.values,
          without: draft.notNeeded,
        };
      }
    }
  }
  return { questions, asked };
}

/** A missing value the person has yet to answer for the whole file is one question, not one per row. */
function requireFields(draft: Draft, fields: Iterable<ImportField>, open: readonly ImportQuestion[]): void {
  const asked = new Set(open.map((question) => question.code));
  if (asked.has("asset-code")) asked.add("assetCode");
  for (const field of fields) {
    if (field.required !== true || draft.values[field.code] !== undefined || draft.notNeeded.has(field.code)) continue;
    if ([field.code, `${field.code}.${draft.input.sheet}`, `${field.code}.${draft.group.code}`].some((code) => asked.has(code))) continue;
    if (draft.issues.some((issue) => issue.field === field.code)) continue;
    draft.issues.push({ field: field.code, code: "REQUIRED" });
  }
}

/**
 * The first of two equal rows stands for both. Two rows for one record that
 * say different things are a question on the later one.
 */
function settleRepeats<Refs>(drafts: readonly Draft[], kind: ImportKind<Refs>, sheets: readonly EvaluatedSheetInput[]): void {
  const firsts = new Map<string, Draft>();
  for (const draft of drafts) {
    if (draft.row !== undefined) continue;
    const keys = kind.keys(draft.values);
    const first = keys.map((key) => firsts.get(key)).find((candidate) => candidate !== undefined && kind.distinct?.(candidate.values, draft.values) !== true);
    if (first === undefined) {
      for (const key of keys) firsts.set(key, draft);
      continue;
    }
    if (draft.input.saved === true) continue;
    if (sameRecord(first, draft)) {
      draft.row = { ...repeatOf(first, draft), notes: columnsApart(first, draft, sheets) };
    } else {
      // Its record is the first row's own, made by this import: the disagreement is still to settle.
      if (first.input.saved === true) draft.existing = undefined;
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
      draft.row = repeatOf(first, draft);
    }
  }
}

function repeatOf(first: Draft, draft: Draft): EvaluatedRow {
  return { ...leftOut(draft.input, "REPEAT", draft.original), repeats: placeOf(first.input), values: draft.values };
}

/** Two shops of one name in two towns look like one supplier when the town is not brought over. */
function columnsApart(first: Draft, draft: Draft, sheets: readonly EvaluatedSheetInput[]): RowNote[] {
  if (first.input.sheet !== draft.input.sheet) return [];
  const columns = sheets.find((sheet) => sheet.position === draft.input.sheet)?.columns ?? [];
  return columns.flatMap((column) => {
    const [before, own] = [first.input, draft.input].map((row) => row.cells[column.index]).map((cell) => (cell == null ? "" : cellText(cell).trim()));
    // A row number differs on every line, and a missing word contradicts nothing.
    const says = (text: string | undefined): text is string => text !== undefined && text !== "" && !/^\d+$/.test(text);
    if (column.field !== null || column.withheld === true || column.heading === "" || !says(before) || !says(own) || plain(before) === plain(own)) return [];
    return [{ code: "COLUMN_DIFFERS" as const, heading: column.heading, value: own }];
  });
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

function isExisting(existing: Draft["existing"]): existing is ExistingRecord {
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
    notes: draft.notes,
    without: draft.notNeeded,
  };
  // Its record is there because this import made it.
  if (input.saved === true) return { ...base, state: "SAVED", issues: [], notes: draft.notes.filter((note) => note.code !== "RECORD_SAYS") };
  if (isExisting(existing)) {
    return { ...base, state: "EXISTING", existingId: existing.recordId, ...(draft.leftOutBy === undefined ? {} : { leftOutBy: draft.leftOutBy }), issues: [] };
  }
  const issues = existing !== undefined && "code" in existing ? [...draft.issues, existing] : [...draft.issues];
  if (issues.length === 0 && refusal !== undefined) issues.push({ code: refusal });
  return { ...base, state: issues.length > 0 ? "TO_FIX" : "READY", issues };
}
