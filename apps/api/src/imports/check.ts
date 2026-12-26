import type { ImportBehindReason } from "@routiq/contracts";
import { isRecord, type EvaluatedRow, type Evaluation } from "./evaluate.js";
import type { RowPlace } from "./kind.js";
import { LINES_NAMED } from "./totals.js";

const FEWEST_COMPARED = 3;
const MOST_COMPARED = 6;

const REASONS: readonly ImportBehindReason[] = ["TO_FIX", "REPEAT_OTHER", "EXISTING_OTHER", "REPEAT", "EXISTING", "HIDDEN", "BY_CHOICE"];

/** The rows that stay out, by why, each reason with its first lines. */
export function rowsBehind({ rows }: Evaluation): { why: ImportBehindReason; rows: number; lines: RowPlace[] }[] {
  const behind = new Map<ImportBehindReason, RowPlace[]>();
  for (const row of rows) {
    const why = isRecord(row) ? whyBehind(row) : undefined;
    if (why !== undefined) behind.set(why, [...(behind.get(why) ?? []), { sheet: row.sheet, line: row.line }]);
  }
  return REASONS.flatMap((why) => {
    const lines = behind.get(why);
    return lines === undefined ? [] : [{ why, rows: lines.length, lines: lines.slice(0, LINES_NAMED) }];
  });
}

function whyBehind({ state, reason, notes }: EvaluatedRow): ImportBehindReason | undefined {
  const other = notes.length > 0;
  if (state === "TO_FIX") return "TO_FIX";
  if (state === "EXISTING") return other ? "EXISTING_OTHER" : "EXISTING";
  if (state !== "LEFT_OUT") return undefined;
  if (reason === "REPEAT") return other ? "REPEAT_OTHER" : "REPEAT";
  return reason === "HIDDEN" ? "HIDDEN" : "BY_CHOICE";
}

/**
 * The rows to hold against the file before agreeing: one of every sheet, since
 * each has its own columns, and first those that are not just what the file says.
 */
export function rowsToCompare({ rows }: Evaluation): EvaluatedRow[] {
  const weight = (row: EvaluatedRow) => (row.corrected.length > 0 ? 2 : row.notes.length > 0 ? 1 : 0);
  const ready = rows.filter((row) => row.state === "READY").sort((left, right) => weight(right) - weight(left));
  const bySheet = [...new Set(ready.map((row) => row.sheet))].flatMap((sheet) => ready.find((row) => row.sheet === sheet) ?? []);
  const chosen = new Set(bySheet.slice(0, MOST_COMPARED));
  for (const row of ready) {
    if (chosen.size >= FEWEST_COMPARED) break;
    chosen.add(row);
  }
  return ready.filter((row) => chosen.has(row));
}
