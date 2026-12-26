import type { Cell } from "./file/cell.js";
import type { EvaluatedRow } from "./evaluate.js";
import type { ImportField, RowPlace } from "./kind.js";
import { parseDecimal, parseSignedAmount } from "./values.js";

/** Why one figure becomes the next. The first four lead from the file's own total to the sum of its rows, the others to what goes in. */
export type TotalStepReason =
  /** Typed as text, which a sum in Excel passes over. */
  | "AS_TEXT"
  /** The cell has no amount of its own, and one was found another way. */
  | "NOT_COUNTED"
  /** The person's correction, or a quantity times its price, says something else than the cell. */
  | "CHANGED"
  /** The file's own rows do not make its own total. */
  | "FILE_GAP"
  | "TO_FIX"
  | "EXISTING"
  | "LEFT_OUT"
  | "SAVED";

export interface TotalStep {
  why: TotalStepReason;
  /** Signed: added to the figure above it. */
  amount: number;
  rows: number;
  /** The first of those rows, each with its part of the amount. */
  lines: (RowPlace & { amount: number })[];
}

/** One sheet's figure, walked from the total written in the file down to what goes in. */
export interface SheetTotal {
  sheet: number;
  /** Written in the sheet's own TOTAL row. A check, never a record. */
  printed?: number;
  /** From `printed` to `file`. Empty when the sheet has no total. */
  toFile: TotalStep[];
  /** Every record row of the sheet, whatever becomes of it. */
  file: number;
  /** From `file` to `ready`. */
  toReady: TotalStep[];
  ready: number;
}

export interface FieldTotal {
  field: string;
  ready: number;
  saved: number;
  sheets: SheetTotal[];
  /** Rows whose amount is missing or unreadable. */
  unknown: { rows: number; lines: RowPlace[] };
}

/** What a cell counts for in the file's own sum, below zero included. */
export interface CellAmount {
  amount: number;
  text: boolean;
}

export const LINES_NAMED = 5;

const LEAVES: readonly [EvaluatedRow["state"], TotalStepReason][] = [
  ["TO_FIX", "TO_FIX"],
  ["EXISTING", "EXISTING"],
  ["LEFT_OUT", "LEFT_OUT"],
  ["SAVED", "SAVED"],
];

export const hasTotal = (field: ImportField): boolean => (field.type === "amount" && field.each !== true) || field.summed === true;

/** Litres have decimals, and adding decimals leaves a trace such as 0.30000000000000004. */
export const tidySum = (sum: number): number => Math.round(sum * 1000) / 1000;

export function amountInFile(cell: Cell | null | undefined, field: ImportField): CellAmount | undefined {
  if (cell == null) return undefined;
  if (field.type === "decimal") {
    const size = parseDecimal(cell, field.unit);
    return size.ok ? { amount: tidySum(size.value), text: cell.kind === "text" } : undefined;
  }
  // An amount under zero can be a problem of its row, and is still part of what the file added up.
  const parsed = parseSignedAmount(cell);
  return parsed.ok ? { amount: parsed.value, text: cell.kind === "text" } : undefined;
}

export function totalOf(
  field: string,
  records: readonly EvaluatedRow[],
  inFile: { rows: ReadonlyMap<string, CellAmount>; printed: ReadonlyMap<number, CellAmount> },
): FieldTotal {
  const lines = records.map((row) => {
    const value = row.values[field];
    const ours = typeof value === "number" ? value : undefined;
    const own = inFile.rows.get(row.id);
    // Once the row is settled the cell no longer counts: an amount the person emptied is gone.
    const settled = row.state === "READY" || row.state === "SAVED" || row.corrected.includes(field);
    const known = ours ?? (settled ? undefined : own?.amount);
    return { row, own, known, best: known ?? 0 };
  });
  type Line = (typeof lines)[number];

  const step = (why: TotalStepReason, some: readonly Line[], part: (line: Line) => number): TotalStep[] => {
    const parts = some.flatMap((line) => (part(line) === 0 ? [] : [{ sheet: line.row.sheet, line: line.row.line, amount: part(line) }]));
    const amount = tidySum(parts.reduce((sum, one) => sum + one.amount, 0));
    return parts.length === 0 ? [] : [{ why, amount, rows: parts.length, lines: parts.slice(0, LINES_NAMED).map((one) => ({ ...one, amount: tidySum(one.amount) })) }];
  };
  const sum = (some: readonly Line[], part: (line: Line) => number = (line) => line.best) =>
    tidySum(some.reduce((total, line) => total + part(line), 0));

  const sheets = [...new Set(records.map((row) => row.sheet))].map((sheet): SheetTotal => {
    const own = lines.filter((line) => line.row.sheet === sheet);
    const printed = inFile.printed.get(sheet);
    return {
      sheet,
      ...(printed === undefined ? {} : { printed: printed.amount }),
      toFile: printed === undefined ? [] : stepsToFile(own, printed),
      file: sum(own),
      toReady: LEAVES.flatMap(([state, why]) => step(why, own.filter((line) => line.row.state === state), (line) => -line.best)),
      ready: sum(own.filter((line) => line.row.state === "READY")),
    };
  });

  function stepsToFile(own: readonly Line[], printed: CellAmount): TotalStep[] {
    const written = (line: Line) => line.own?.amount ?? 0;
    const asText = own.filter((line) => line.own?.text === true);
    // A CSV writes everything as text, its total included. In a workbook the total passes over text, unless the person added
    // it up by hand: the reading that leaves less to explain is the likely one.
    const withText = sum(own, written) - printed.amount;
    const withoutText = sum(own.filter((line) => line.own?.text !== true), written) - printed.amount;
    const added = printed.text || Math.abs(withText) <= Math.abs(withoutText);
    const gap = tidySum(added ? withText : withoutText);
    return [
      ...(added ? [] : step("AS_TEXT", asText, written)),
      ...step("NOT_COUNTED", own.filter((line) => line.own === undefined), (line) => line.best),
      ...step("CHANGED", own.filter((line) => line.own !== undefined), (line) => tidySum(line.best - written(line))),
      ...(gap === 0 ? [] : [{ why: "FILE_GAP" as const, amount: gap, rows: 0, lines: [] }]),
    ];
  }

  // Nothing is missing from the total when a row left out had an empty cell.
  const lacks = (row: EvaluatedRow) => row.without?.has(field) !== true && !(row.state === "LEFT_OUT" && row.original[field] === undefined);
  const unknown = lines.filter(({ known, row }) => known === undefined && lacks(row)).map(({ row }) => ({ sheet: row.sheet, line: row.line }));
  return {
    field,
    ready: sum(lines.filter((line) => line.row.state === "READY")),
    saved: sum(lines.filter((line) => line.row.state === "SAVED")),
    sheets,
    unknown: { rows: unknown.length, lines: unknown.slice(0, LINES_NAMED) },
  };
}
