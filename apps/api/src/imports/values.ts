import type { Cell } from "./file/cell.js";

/** Why a cell cannot be used as it stands. The person fixes it; nothing is guessed. */
export type CellProblem =
  | "REQUIRED"
  | "UNREADABLE"
  | "AMBIGUOUS"
  | "FRACTION"
  | "NOT_WHOLE"
  | "NEGATIVE"
  | "TOO_LONG"
  | "OUT_OF_RANGE"
  | "IN_THE_FUTURE"
  | "UNKNOWN_CHOICE"
  | "NOT_CALCULATED"
  | "SPREADSHEET_ERROR";

export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: CellProblem };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const no = (problem: CellProblem): { ok: false; problem: CellProblem } => ({ ok: false, problem });

/** Words compared without accents, capitals or punctuation. */
export function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/œ/gi, "oe")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** A cell as a person reads it. Used on the screen and to group equal values. */
export function cellText(cell: Cell): string {
  switch (cell.kind) {
    case "text":
    case "error":
      return cell.text;
    case "number":
      return Number.isInteger(cell.number) ? BigInt(cell.number).toString() : String(cell.number);
    case "date":
      return cell.date;
    case "uncalculated":
      return "";
  }
}

const SPACES = /[\s\u00a0\u202f']/g;

/**
 * Whole numbers with any grouping: "1 250 000", "1.250.000", "1,250,000.00".
 * XAF has no subunit, so a single group such as "35,000" is thirty-five
 * thousand. A real fraction is refused, never rounded.
 */
function wholeFromText(text: string): Parsed<number> {
  const compact = text.replace(SPACES, "");
  const negative = /^-|^\(.*\)$/.test(compact);
  const digits = compact.replace(/^[-+]/, "").replace(/^\((.*)\)$/, "$1");
  const match =
    /^(\d+)$/.exec(digits) ??
    /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(digits) ??
    /^(\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(digits) ??
    /^(\d+)[.,](\d{1,2})$/.exec(digits);
  if (match === null) return no("UNREADABLE");
  if (match[2] !== undefined && Number(match[2]) !== 0) return no("FRACTION");
  if (negative) return no("NEGATIVE");
  return bounded(Number((match[1] ?? "").replace(/[.,]/g, "")));
}

function bounded(value: number): Parsed<number> {
  return Number.isSafeInteger(value) ? ok(value) : no("OUT_OF_RANGE");
}

function wholeFromNumber(number: number): Parsed<number> {
  if (number < 0) return no("NEGATIVE");
  // Excel sums carry noise such as 18500000.000000004.
  const rounded = Math.round(number);
  return Math.abs(number - rounded) < 1e-6 ? bounded(rounded) : no("FRACTION");
}

function unusable(cell: Cell): { ok: false; problem: CellProblem } | undefined {
  if (cell.kind === "error") return no("SPREADSHEET_ERROR");
  if (cell.kind === "uncalculated") return no("NOT_CALCULATED");
  return undefined;
}

export function parseAmount(cell: Cell): Parsed<number> {
  const bad = unusable(cell);
  if (bad) return bad;
  if (cell.kind === "number") return wholeFromNumber(cell.number);
  if (cell.kind !== "text") return no("UNREADABLE");
  return wholeFromText(cell.text.replace(/\s*(f\s*\.?\s*cfa|fcfa|xaf|cfa|f)\.?\s*$/i, "").replace(/^\s*(fcfa|xaf|cfa)\s*/i, ""));
}

/** An amount that may be below zero, written "-45 000" or "(45 000 F CFA)". */
export function parseSignedAmount(cell: Cell): Parsed<number> {
  const inside = cell.kind === "text" ? /^\s*\((.*)\)\s*$/.exec(cell.text)?.[1] : undefined;
  if (cell.kind === "text" && inside !== undefined) {
    const size = parseAmount({ ...cell, text: inside });
    return size.ok ? ok(0 - size.value) : size;
  }
  const parsed = parseAmount(cell);
  if (parsed.ok || parsed.problem !== "NEGATIVE") return parsed;
  const without = cell.kind === "number" ? { ...cell, number: -cell.number } : cell.kind === "text" ? { ...cell, text: cell.text.replace(/[-()]/g, "") } : cell;
  const size = parseAmount(without);
  return size.ok ? ok(0 - size.value) : size;
}

/** The unit behind a quantity of fuel. */
export const LITRES = /\s*(l|litres?|liters?)\.?\s*$/i;

const TWO_WAYS = /^\d{1,3}[.,]\d{3}$/;

function withoutUnit(cell: Cell, unit: RegExp | undefined): Cell {
  return cell.kind === "text" && unit !== undefined ? { ...cell, text: cell.text.replace(unit, "") } : cell;
}

/** A count. "2,500" could be 2.5 kg or 2 500 pieces, so it is asked. */
export function parseWhole(cell: Cell, unit?: RegExp): Parsed<number> {
  const bare = withoutUnit(cell, unit);
  return bare.kind === "text" && TWO_WAYS.test(bare.text.replace(SPACES, "")) ? no("AMBIGUOUS") : wholeOf(bare);
}

/** Something else than francs, so a fraction is named without the franc. */
function wholeOf(cell: Cell): Parsed<number> {
  const parsed = parseAmount(cell);
  return !parsed.ok && parsed.problem === "FRACTION" ? no("NOT_WHOLE") : parsed;
}

export function parseDistance(cell: Cell): Parsed<number> {
  return wholeOf(withoutUnit(cell, /\s*(kms?|kilom[eè]tres?)\.?\s*$/i));
}

/** A number that may have decimals. "1.500" could be 1.5 or 1 500, so it is asked. */
export function parseDecimal(cell: Cell, unit?: RegExp): Parsed<number> {
  const bad = unusable(cell);
  if (bad) return bad;
  // Excel stores 45.3 as 45.300000000000004.
  if (cell.kind === "number") return cell.number < 0 ? no("NEGATIVE") : ok(Number(cell.number.toPrecision(12)));
  if (cell.kind !== "text") return no("UNREADABLE");
  const compact = cell.text.replace(unit ?? /$^/, "").replace(SPACES, "");
  if (TWO_WAYS.test(compact)) return no("AMBIGUOUS");
  if (!/^\d+([.,]\d+)?$/.test(compact)) return no("UNREADABLE");
  return ok(Number(compact.replace(",", ".")));
}

export type DateOrder = "DMY" | "MDY";

interface DateParts {
  first: number;
  second: number;
  year: number;
}

const NUMERIC_DATE = /^(\d{1,2})[/.\-\s](\d{1,2})[/.\-\s](\d{2}|\d{4})$/;

/** The company's day decides the century: "20" is 2020, "99" is 1999. */
function fullYear(text: string, today: string): number {
  if (text.length === 4) return Number(text);
  const short = Number(text);
  return short <= (Number(today.slice(0, 4)) % 100) + 1 ? 2000 + short : 1900 + short;
}

function numericParts(text: string, today: string): DateParts | undefined {
  const match = NUMERIC_DATE.exec(text.trim());
  if (match === null) return undefined;
  return { first: Number(match[1]), second: Number(match[2]), year: fullYear(match[3] ?? "", today) };
}

/** The day as written in the file, or nothing when the calendar has no such day (31/02). */
export function isoDate(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

const MONTHS = [
  ["janvier", "janv", "january", "jan"],
  ["fevrier", "fevr", "fev", "february", "feb"],
  ["mars", "march", "mar"],
  ["avril", "avr", "april", "apr"],
  ["mai", "may"],
  ["juin", "june", "jun"],
  ["juillet", "juil", "july", "jul"],
  ["aout", "august", "aug"],
  ["septembre", "sept", "september", "sep"],
  ["octobre", "october", "oct"],
  ["novembre", "november", "nov"],
  ["decembre", "december", "dec"],
];

function namedMonthDate(text: string, today: string): string | undefined {
  const match = /^(\d{1,2})(?: er)? (\p{L}+) (\d{2}|\d{4})$/u.exec(plain(text).replace(/^1er /, "1 "));
  if (match === null) return undefined;
  const month = MONTHS.findIndex((names) => names.includes(match[2] ?? ""));
  return month < 0 ? undefined : isoDate(fullYear(match[3] ?? "", today), month + 1, Number(match[1]));
}

/**
 * Day first or month first, settled by the whole column: one "23/03" proves it
 * for its neighbours. "ASK" when nothing in the column does.
 */
export function dateOrder(cells: Iterable<Cell>, today: string): DateOrder | "ASK" | undefined {
  let dayFirst = 0;
  let monthFirst = 0;
  let open = 0;
  for (const cell of cells) {
    if (cell.kind !== "text") continue;
    const parts = numericParts(cell.text, today);
    if (parts === undefined) continue;
    if (parts.first > 12 && parts.second <= 12) dayFirst += 1;
    else if (parts.second > 12 && parts.first <= 12) monthFirst += 1;
    else if (parts.first !== parts.second && parts.first <= 12 && parts.second <= 12) open += 1;
  }
  if (dayFirst > monthFirst) return "DMY";
  if (monthFirst > dayFirst) return "MDY";
  return open > 0 || dayFirst > 0 ? "ASK" : undefined;
}

export function parseDate(cell: Cell, order: DateOrder | "ASK" | undefined, today: string): Parsed<string> {
  const bad = unusable(cell);
  if (bad) return bad;
  if (cell.kind === "date") return ok(cell.date);
  if (cell.kind !== "text") return no("UNREADABLE");
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cell.text.trim());
  if (iso !== null) {
    const date = isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return date === undefined ? no("UNREADABLE") : ok(date);
  }
  const parts = numericParts(cell.text, today);
  if (parts === undefined) {
    const named = namedMonthDate(cell.text, today);
    return named === undefined ? no("UNREADABLE") : ok(named);
  }
  if (order === "ASK" && parts.first !== parts.second) return no("AMBIGUOUS");
  const [day, month] = order === "MDY" ? [parts.second, parts.first] : [parts.first, parts.second];
  const date = isoDate(parts.year, month, day);
  return date === undefined ? no("UNREADABLE") : ok(date);
}
