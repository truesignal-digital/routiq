import { readFileSync } from "node:fs";
import { evaluateImport, type EvaluatedRowInput, type GivenAnswer } from "../evaluate.js";
import { readImportFile } from "../file/read-file.js";
import type { ImportKind } from "../kind.js";
import { prepareSheets } from "../prepare.js";

export interface SampleSetup {
  answers?: Readonly<Record<string, GivenAnswer>>;
  /** What the person typed or decided about a row. */
  change?: (row: EvaluatedRowInput) => Partial<EvaluatedRowInput>;
  /** The sheets the person chose. All of them, as the import first offers them, when left out. */
  sheets?: readonly string[];
}

/** Reads a sample file as `start-import` does and works its rows out, without a database. */
export function runSample<Refs>(kind: ImportKind<Refs>, refs: Refs, name: string, { answers = {}, change = () => ({}), sheets: chosen }: SampleSetup = {}) {
  const file = readImportFile(readFileSync(new URL(`./${name}`, import.meta.url)), name);
  const sheets = prepareSheets(file.sheets, kind.fields(refs))
    .filter((sheet) => chosen?.includes(sheet.name) ?? true)
    .map((sheet) => (chosen === undefined ? sheet : { ...sheet, included: true }));
  const rows = sheets.flatMap((sheet) =>
    sheet.rows.map((row): EvaluatedRowInput => {
      const input = { ...row, id: `${sheet.position}-${row.line}`, sheet: sheet.position, corrections: {}, decision: null };
      return { ...input, ...change(input) };
    }),
  );
  const result = evaluateImport({ kind, refs, sheets, rows, answers, today: "2026-12-25", timezone: "Africa/Douala" });
  return {
    ...result,
    sheets,
    line: (line: number, sheet = sheets[0]?.position) => result.rows.find((row) => row.line === line && row.sheet === sheet),
    question: (code: string) => result.questions.find((question) => question.code === code),
  };
}
