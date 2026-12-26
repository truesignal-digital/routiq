import type { ImportResponse } from "@routiq/contracts";
import type { ImportWrite } from "./useImportWrite.js";
import type { ImportWords } from "./words.js";

export const IMPORT_STEPS = ["columns", "questions", "rows", "check", "result"] as const;

export type ImportStep = (typeof IMPORT_STEPS)[number];

/** Columns ROUTIQ matched on a guess: the person agrees to them, or changes them. */
export function unsureColumns(record: ImportResponse): number {
  return record.sheets
    .filter((sheet) => sheet.included)
    .flatMap((sheet) => sheet.columns)
    .filter((column) => column.field !== null && !column.sure).length;
}

export function openQuestions(record: ImportResponse): number {
  return record.questions.filter((question) => question.answer === undefined).length;
}

/** What each step still asks of the person. */
export function leftToDo(record: ImportResponse): Record<ImportStep, number> {
  return { columns: unsureColumns(record), questions: openQuestions(record), rows: record.counts.toFix, check: 0, result: 0 };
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

/** What the page hands every step. A step that is done passes on the import as the server now has it. */
export interface StepProps {
  record: ImportResponse;
  words: ImportWords;
  write: ImportWrite;
  onNext: (record: ImportResponse) => void;
}
