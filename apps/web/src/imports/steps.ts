import type { TFunction } from "i18next";
import type { ImportResponse, ImportRow } from "@routiq/contracts";
import type { ImportColumn, ImportQuestion, ImportSheet } from "./useImports.js";
import type { ImportWrite } from "./useImportWrite.js";
import type { ImportWords } from "./words.js";

export const IMPORT_STEPS = ["columns", "questions", "rows", "check", "result"] as const;

export type ImportStep = (typeof IMPORT_STEPS)[number];

/** What the person chose and has not saved yet. It outlives the open step, so another tab does not lose it. */
export interface Drafts {
  /** The field each column goes to, by `columnKey`. */
  columns: Readonly<Record<string, string | null>>;
  answers: Readonly<Record<string, string>>;
}

const NO_DRAFTS: Drafts = { columns: {}, answers: {} };

export const columnKey = (sheet: ImportSheet, column: ImportColumn) => `${sheet.position}.${column.index}`;

export function isGuess(sheet: ImportSheet, column: ImportColumn, { columns }: Drafts): boolean {
  return columns[columnKey(sheet, column)] === undefined && column.field !== null && !column.sure;
}

/** The answer on screen: the one being given, unless the question no longer offers it. */
export function answerTo(question: ImportQuestion, { answers }: Drafts): string {
  const draft = answers[question.code];
  const offered = draft !== undefined && (question.options === undefined || question.options.some(({ code }) => code === draft));
  return offered ? draft : (question.answer ?? "");
}

/** Columns ROUTIQ matched on a guess: the person agrees to them, or changes them. */
export function unsureColumns(record: ImportResponse, drafts: Drafts = NO_DRAFTS): number {
  return record.sheets
    .filter((sheet) => sheet.included)
    .flatMap((sheet) => sheet.columns.filter((column) => isGuess(sheet, column, drafts))).length;
}

export function openQuestions(record: ImportResponse, drafts: Drafts = NO_DRAFTS): number {
  return record.questions.filter((question) => answerTo(question, drafts) === "").length;
}

/** What each step still asks of the person. Rows wait for the questions: an open one counts against every row it touches. */
export function leftToDo(record: ImportResponse, drafts: Drafts = NO_DRAFTS): Record<ImportStep, number> {
  return {
    columns: unsureColumns(record, drafts),
    questions: openQuestions(record, drafts),
    rows: openQuestions(record) > 0 ? 0 : record.counts.toFix,
    check: 0,
    result: 0,
  };
}

/** The steps an import has now: its columns are settled once it was confirmed, and nothing can change while it runs. */
export function stepsOf(record: ImportResponse): readonly ImportStep[] {
  if (record.run?.state === "RUNNING") return ["result"];
  if (record.status === "DRAFT") return ["columns", "questions", "rows", "check"];
  return record.counts.ready + record.counts.toFix > 0 ? ["result", "questions", "rows", "check"] : ["result", "rows"];
}

/** Where the page opens: the result once there is one, else the first step with something left to do. */
export function nextStep(record: ImportResponse): ImportStep {
  if (record.run !== undefined) return "result";
  if (record.sheets.every((sheet) => !sheet.included)) return "columns";
  const left = leftToDo(record);
  return stepsOf(record).find((step) => left[step] > 0) ?? "check";
}

/** The rows that stay out for good, each reason with its count. */
export function notNeeded(t: TFunction, counts: ImportResponse["counts"]): string[] {
  return [
    ...(counts.existing > 0 ? [t("imports.check.existing", { count: counts.existing })] : []),
    ...(counts.leftOut > 0 ? [t("imports.check.leftOut", { count: counts.leftOut })] : []),
  ];
}

const NOT_RECORDS: ReadonlySet<ImportRow["reason"]> = new Set(["TOTAL", "NOTE", "HEADER_AGAIN", "EMPTY"]);

/** A total, a note or an empty line: it is in the file, and no count includes it. */
export function isRecordRow(row: ImportRow): boolean {
  return !NOT_RECORDS.has(row.reason);
}

/** What the page hands every step. A step that is done passes on the import as the server now has it. */
export interface StepProps {
  record: ImportResponse;
  words: ImportWords;
  write: ImportWrite;
  onNext: (record: ImportResponse) => void;
}

/** The steps with something to choose keep it in the page's drafts until it is saved. */
export interface DraftStepProps extends StepProps {
  drafts: Drafts;
  onDrafts: (change: (before: Drafts) => Drafts) => void;
}
