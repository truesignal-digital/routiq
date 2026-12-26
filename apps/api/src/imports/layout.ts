import type { Cell, SheetRow } from "./file/cell.js";
import type { ImportField } from "./kind.js";
import { cellText, isoDate, plain } from "./values.js";

export interface SheetColumn {
  index: number;
  /** The heading as the file writes it; empty when the column has none. */
  heading: string;
  field: string | null;
  /** False until the person agrees: a guessed match, or a column nothing matched. */
  sure: boolean;
  /** Pay or a PIN code: the cells were never copied out of the file. */
  withheld?: true;
}

const HEADER_SEARCH_ROWS = 40;

/** Pay and secrets have no business in a table any administrator can open. */
const WITHHELD = /\b(salaire|salaires|paie|paye(?! (par|a|le|en|via)\b)|remuneration|salary|wage|wages|appointements|pin|code (pin|secret|confidentiel)|mot de passe|password)\b/;

/** "Paye" is a wage and "Payé" only says that something was paid. */
function namesPayOrSecret(text: string): boolean {
  return WITHHELD.test(plain(text.normalize("NFC").replace(/pay(é|É)e?s?(?!\p{L})/giu, " ")));
}

/** A number, an amount or a date: a line that holds one is a line of the list, such as an expense called "Salaire". A year can be a heading. */
function isFigure(cell: Cell): boolean {
  if (/^(19|20)\d\d$/.test(cellText(cell).trim())) return false;
  return cell.kind !== "text" || /^[\d\s.,/:+-]*\d[\d\s.,/:+-]*(f|fcfa|f cfa|xaf|cfa)?$/i.test(cell.text.trim());
}

/** "Prix d'achat (F CFA)" and "Kilométrage en km" are the heading without the unit. */
function headingWords(text: string): string {
  const bare = plain(text.replace(/\([^)]*\)/g, " "));
  const words = bare === "" ? plain(text) : bare;
  const withoutUnit = words.replace(/ (en )?(f cfa|fcfa|xaf|cfa|km|t)$/, "");
  return withoutUnit === "" ? words : withoutUnit;
}

function containsWords(heading: string, name: string): boolean {
  return ` ${heading} `.includes(` ${name} `);
}

interface FieldNames {
  code: string;
  exact: ReadonlySet<string>;
  loose: readonly string[];
  alone: ReadonlySet<string>;
}

function fieldNames(fields: readonly ImportField[]): FieldNames[] {
  return fields.map((field) => ({
    code: field.code,
    exact: new Set(field.names.map(headingWords)),
    loose: [...(field.guesses ?? []), ...field.names].map(headingWords).filter((name) => name.length >= 4),
    alone: new Set((field.alone ?? []).map(headingWords)),
  }));
}

/** Exact headings first, so "Année modèle" is the year before "modèle" can claim it. */
export function matchColumns(header: readonly (Cell | null)[], fields: readonly ImportField[]): SheetColumn[] {
  const names = fieldNames(fields);
  const taken = new Set<string>();
  const columns = header.map((cell, index): SheetColumn => {
    const heading = cell === null ? "" : cellText(cell);
    return { index, heading, field: null, sure: false };
  });
  const claim = (column: SheetColumn, code: string, sure: boolean) => {
    taken.add(code);
    column.field = code;
    column.sure = sure;
  };
  for (const column of columns) {
    const words = headingWords(column.heading);
    const match = words === "" ? undefined : names.find((name) => !taken.has(name.code) && name.exact.has(words));
    if (match) claim(column, match.code, true);
  }
  for (const column of columns) {
    if (column.field !== null) continue;
    const words = headingWords(column.heading);
    if (words === "") continue;
    const found = names
      .filter((name) => !taken.has(name.code))
      .flatMap((name) => [...name.loose.filter((loose) => containsWords(words, loose)), ...(name.alone.has(words) ? [words] : [])].map((loose) => ({ code: name.code, loose })))
      .sort((left, right) => right.loose.length - left.loose.length)[0];
    if (found) claim(column, found.code, false);
  }
  return columns;
}

/** The line holding the most headings we know. A title or a group heading knows fewer. */
export function findHeader(rows: readonly SheetRow[], fields: readonly ImportField[]): number | undefined {
  let best: { line: number; score: number } | undefined;
  for (const row of rows.slice(0, HEADER_SEARCH_ROWS)) {
    const matched = matchColumns(row.cells, fields).filter((column) => column.field !== null);
    if (matched.length < 2) continue;
    const score = matched.reduce((sum, column) => sum + (column.sure ? 2 : 1), 0);
    if (best === undefined || score > best.score) best = { line: row.line, score };
  }
  return best?.line;
}

/**
 * Column positions whose heading names pay or a secret, also when it stands on
 * another line than the one found. A column whose own heading is one of ours
 * stays: a line "Salaires" above some expenses is a title, not its heading.
 * Except an amount, since "Salaires" above "Montant" does say what it is.
 */
export function withheldColumns(rows: readonly SheetRow[], headerLine: number | null, fields: readonly ImportField[]): Set<number> {
  const found = new Set<number>();
  const header = rows.find((row) => row.line === headerLine)?.cells ?? [];
  const amounts = new Set(fields.filter((field) => field.type === "amount").map((field) => field.code));
  const known = new Set(matchColumns(header, fields).flatMap(({ index, field }) => (field === null || amounts.has(field) ? [] : [index])));
  for (const row of rows.slice(0, HEADER_SEARCH_ROWS)) {
    if (row.line !== headerLine && row.cells.some((cell) => cell !== null && isFigure(cell))) continue;
    row.cells.forEach((cell, index) => {
      if (row.line !== headerLine && known.has(index)) return;
      // A long cell is a sentence, not a heading.
      if (cell?.kind === "text" && cell.text.length <= 40 && namesPayOrSecret(cell.text)) found.add(index);
    });
  }
  return found;
}

export type LeftOutReason = "TOTAL" | "NOTE" | "HEADER_AGAIN" | "EMPTY";

/** Rows under the header that are not records. The person can still take one back. */
export function notARecord(
  cells: readonly (Cell | null)[],
  header: readonly (Cell | null)[],
  columns: readonly SheetColumn[],
): LeftOutReason | undefined {
  const filled = cells.filter((cell) => cell !== null);
  const first = filled[0];
  if (first === undefined) return "EMPTY";
  if (first.kind === "text" && /^(sous |grand )?(total|totaux|totals|subtotal|sub total)\b/.test(plain(first.text))) return "TOTAL";
  if (filled.length === 1 && columns.filter((column) => column.heading !== "").length > 2) return "NOTE";
  const known = columns.filter((column) => column.field !== null);
  const repeated = known.filter((column) => {
    const cell = cells[column.index];
    const heading = header[column.index];
    return cell != null && heading != null && plain(cellText(cell)) === plain(cellText(heading));
  });
  return known.length > 1 && repeated.length === known.length ? "HEADER_AGAIN" : undefined;
}

const DATE_IN_TEXT = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g;

/** Full dates written above the header. Day first, as every French title is. */
export function datesAbove(rows: readonly SheetRow[], headerLine: number): string[] {
  const found = new Set<string>();
  for (const row of rows) {
    if (row.line >= headerLine) break;
    for (const cell of row.cells) {
      if (cell?.kind === "date") found.add(cell.date);
      if (cell?.kind !== "text") continue;
      for (const [, day, month, year] of cell.text.matchAll(DATE_IN_TEXT)) {
        const date = isoDate(Number(year), Number(month), Number(day));
        if (date !== undefined) found.add(date);
      }
    }
  }
  return [...found];
}
