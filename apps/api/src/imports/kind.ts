import type { ModuleCode, Role } from "@routiq/contracts";
import type { AuthContext } from "../auth/types.js";
import type { TenantTx } from "../db/tenant.js";
import type { CellProblem } from "./values.js";

export interface ImportChoice {
  code: string;
  labelFr: string;
  labelEn: string;
  /** Other words the company's file may use for it. */
  names?: readonly string[];
}

export interface ImportField {
  code: string;
  /** Only for a field the company's own categories make: the others have their words on the screen. */
  label?: { labelFr: string; labelEn: string };
  type: "text" | "amount" | "whole" | "year" | "distance" | "decimal" | "date" | "choice";
  required?: true;
  /** A row can do without it, but a sheet without its column is likely another list. */
  telling?: true;
  maxLength?: number;
  min?: number;
  max?: number;
  /** Words a number may carry, such as "3 pcs" or "45 L". */
  unit?: RegExp;
  /**
   * Worked out by `complete`, never read from a row. Its column only gives the
   * file's own total, to compare.
   */
  derived?: true;
  /** An amount for one piece: its column has no total. */
  each?: true;
  /** A quantity whose column is added up like an amount, such as litres. */
  summed?: true;
  /** An amount that may be below zero: money that came back. */
  signed?: true;
  /** Often written on the first line of a group only. The person says whether the lines below take it. */
  fillsDown?: true;
  /** A date that already happened, such as a purchase. */
  past?: true;
  choices?: readonly ImportChoice[];
  /** Headings that mean this field and nothing else, French and English. */
  names: readonly string[];
  /** Headings that probably mean it. The person is asked to confirm. */
  guesses?: readonly string[];
  /** Headings that probably mean it with nothing beside them: "Assurance", and not "Compagnie d'assurance". */
  alone?: readonly string[];
}

/** One line of the file. Its number is only unique inside its sheet. */
export interface RowPlace {
  sheet: number;
  line: number;
}

export type FieldValues = Readonly<Record<string, string | number>>;

export interface ImportQuestion {
  code: string;
  type: "choice" | "date";
  options?: readonly { code: string; labelFr?: string; labelEn?: string }[];
  /** Read in the file and offered, never applied without an answer. */
  suggestion?: string;
  /** How many rows the answer changes. */
  rows: number;
  /** Rows the answer given does not cover: they joined since, or are now compared with something else. The question is open again. */
  changed?: number;
  /** For a question a kind asks about a set of rows: what the person is shown. The answer names it. */
  seen?: string;
  /** For a question about one column: its heading in the file. */
  heading?: string;
  /** For a question about a few rows: the first of them, in the file's own words. */
  about?: readonly RowInWords[];
}

export interface RowIssue {
  /** Absent when the whole row is concerned. */
  field?: string;
  code: CellProblem | string;
  /** A choice that looks right. Offered, never applied. */
  suggestion?: string;
  /** The other line, for two rows that disagree. */
  other?: RowPlace;
}

export interface ExistingRecord {
  recordId: string;
  /** What the record says where the row says something else. No value: the record has none. An import never changes it. */
  differs?: readonly { field: string; value?: string | number; day?: string }[];
}

/** The row still adds something, to a record that says something else and keeps it. */
export type AddsToRecord = Required<Pick<ExistingRecord, "differs">>;

/** One normal command a row becomes. Frozen when the person confirms. */
export interface PlannedCommand {
  name: string;
  version: number;
  payload: Record<string, unknown>;
  /** The command changes the record this earlier command of the row made. */
  after?: string;
}

export interface KindContext<Refs> {
  refs: Refs;
  /** Fields that have a column. */
  matched: ReadonlySet<string>;
  answers: Readonly<Record<string, string>>;
  /** The company's day, YYYY-MM-DD. */
  today: string;
  timezone: string;
}

export interface QuestionInput<Refs> extends KindContext<Refs> {
  rows: readonly FieldValues[];
  /** Dates written above the header, such as "État du parc au 30/11/2026". */
  titleDates: readonly string[];
  /** The sheets those rows come from, in order. */
  sheets: readonly (SheetName & { rows: number })[];
  /** The headings those rows stand under, in order. */
  groups: readonly (RowGroup & { rows: number })[];
  /** Rows that need this field and whose cell the file or the person left empty, whatever was answered since. */
  lacking(field: string): { rows: number; sheets: readonly SheetName[] };
}

/** A row named by its first filled cells. */
export interface RowInWords extends RowPlace {
  cells: { field: string; text: string }[];
}

export interface SheetName {
  position: number;
  name: string;
}

/** Rows under a line of their own, such as "AGENCE DE DOUALA". Before any such line, the sheet is the group. */
export interface RowGroup {
  /** The sheet, and the line of the heading when there is one. */
  code: string;
  heading: string;
}

/** What a row says, beside the values that could be read. */
export interface RowInFile {
  sheet: SheetName;
  group: RowGroup;
  /** The file's own words, by field. */
  original: Readonly<Record<string, string>>;
  /** Fields whose value could not be read, already a problem of their own. */
  unread: ReadonlySet<string>;
  /** Fields the person typed or chose again, so the file's words no longer count. */
  corrected: ReadonlySet<string>;
}

/** A row beside the others, for a question no row can settle alone. */
export interface JudgedRow {
  id: string;
  /** This import made its record. Others are still judged beside it; nothing is asked about the row itself. */
  saved: boolean;
  place: RowPlace;
  sheet: SheetName;
  values: FieldValues;
  original: Readonly<Record<string, string>>;
}

/**
 * Rows that may be wrong together, such as money the file holds twice. The
 * person decides for all of them, and can bring one row back by itself.
 */
export interface RowSet {
  /** The question's code. */
  code: string;
  rows: readonly {
    id: string;
    /** What it was compared with. When something is added here, whatever was decided about the row no longer counts. */
    against?: readonly string[];
    /** What the row is when it stays out. Without it: left out by choice. */
    is?: { repeats: RowPlace } | { existing: ExistingRecord };
  }[];
  /** To bring them in or leave them out, unless the kind has other answers. `LEAVE_OUT` always leaves them out. */
  options?: ImportQuestion["options"];
  suggestion?: string;
}

export interface JudgeContext<Refs> extends KindContext<Refs> {
  /** The records this import already made. */
  ownRecordIds: ReadonlySet<string>;
}

/** A record several rows need, such as the item two stores hold. */
export interface SharedRecord {
  key: string;
  /** What those rows must say alike. */
  alike: readonly string[];
  /** This row brings nothing else, so one of them is enough. */
  only: boolean;
}

export interface RowNote {
  code:
    /** The file worked this amount out itself, and got something else. */
    | "FILE_SAYS"
    /** The record that is already there says something else, or nothing. */
    | "RECORD_SAYS"
    /** The row it repeats differs in a column that is not brought over. */
    | "COLUMN_DIFFERS"
    /** Saved without the vehicle it names, as the person answered. */
    | "WITHOUT_VEHICLE"
    /** More litres than the vehicle's tank holds, so a second person looks at it. */
    | "ABOVE_TANK";
  field?: string;
  heading?: string;
  value?: string | number;
  /** The day the record says it. */
  day?: string;
}

/**
 * A kind of record a company can bring (ADR-0021). The module that owns the
 * record registers it, the way it registers its commands; the frame knows
 * nothing about vehicles or expenses.
 */
export interface ImportKind<Refs = unknown> {
  code: string;
  module: ModuleCode;
  roles: readonly Role[];
  /** Who may confirm, when that is not everyone who may prepare. */
  confirmRoles?: readonly Role[];
  /** What the company already has, read once per evaluation. */
  load(tx: TenantTx, auth: AuthContext): Promise<Refs>;
  fields(refs: Refs): readonly ImportField[];
  questions(input: QuestionInput<Refs>): readonly ImportQuestion[];
  /** The row says, in any column, that the company no longer has this record: asked about, never decided. */
  gone?(cells: readonly string[]): boolean;
  /** Applies the answers given for the whole file, and rules between fields. */
  complete(values: FieldValues, context: KindContext<Refs>, row: RowInFile): {
    values: FieldValues;
    issues: RowIssue[];
    /** Fields this row does without: what is wrong or missing there does not matter. */
    notNeeded?: readonly string[];
    notes?: readonly RowNote[];
  };
  /** Asked in order, each about the rows the ones before it did not leave out. */
  sets?: readonly ((rows: readonly JudgedRow[], context: JudgeContext<Refs>) => RowSet | undefined)[];
  /** Two rows with one key in common are the same record. */
  keys(values: FieldValues): readonly string[];
  /** Two rows that share a key and still say they are two records, such as namesakes with a staff number each. */
  distinct?(one: FieldValues, other: FieldValues): boolean;
  /** The record that is already in ROUTIQ, or what stands in the way of a new one. */
  existing(values: FieldValues, refs: Refs, ownRecordId: string | undefined): ExistingRecord | AddsToRecord | RowIssue | undefined;
  shared?(values: FieldValues): SharedRecord | undefined;
  /**
   * `recordId` stays the same on every attempt, so a retry sends the same
   * payload. `sharedBy` is the `recordId` of the earlier row that makes the
   * shared record.
   */
  plan(values: FieldValues, recordId: string, context: KindContext<Refs>, sharedBy?: string): readonly PlannedCommand[];
  /** Fields the check screen counts the new records by. */
  groupBy: readonly string[];
  /** For a row that becomes several records: one group each, in place of `groupBy`. */
  groupsOf?(values: FieldValues, refs: Refs): readonly Record<string, string>[];
  /** Counted from the records themselves, never from what the runner says it did. */
  saved(tx: TenantTx, workspaceId: string, importId: string): Promise<{ records: number; totals: Record<string, number>; waiting?: number }>;
}

const kinds = new Map<string, ImportKind>();

export function registerImportKind<Refs>(kind: ImportKind<Refs>): void {
  if (kinds.has(kind.code)) throw new Error(`import kind registered twice: ${kind.code}`);
  kinds.set(kind.code, kind as ImportKind);
}

export function importKind(code: string): ImportKind | undefined {
  return kinds.get(code);
}

export function importKinds(): readonly ImportKind[] {
  return [...kinds.values()];
}
