import type { Cell, Sheet, SheetRow } from "./file/cell.js";
import type { ImportField } from "./kind.js";
import { findHeader, matchColumns, withheldColumns, type SheetColumn } from "./layout.js";
import { cellText } from "./values.js";

export interface PreparedSheet {
  position: number;
  name: string;
  hidden: boolean;
  included: boolean;
  headerLine: number | null;
  columns: SheetColumn[];
  rows: SheetRow[];
}

/** The columns of a sheet once its header line is known, with pay and PIN columns marked. */
export function sheetColumns(
  rows: readonly SheetRow[],
  headerLine: number | null,
  fields: readonly ImportField[],
  withheld: ReadonlySet<number>,
): SheetColumn[] {
  const width = rows.reduce((most, row) => Math.max(most, row.cells.length), 0);
  const header = rows.find((row) => row.line === headerLine)?.cells ?? [];
  const cells = Array.from({ length: width }, (_, index) => (withheld.has(index) ? null : (header[index] ?? null)));
  return matchColumns(cells, fields).map((column) => {
    const heading = header[column.index];
    return withheld.has(column.index)
      ? { ...column, heading: heading == null ? "" : cellText(heading), field: null, sure: true, withheld: true as const }
      : column;
  });
}

/**
 * What is stored of a file. Pay and PIN cells are dropped here, so they never
 * reach a table: the file itself keeps them.
 */
export function prepareSheets(sheets: readonly Sheet[], fields: readonly ImportField[]): PreparedSheet[] {
  const prepared = sheets.map((sheet, position): PreparedSheet => {
    const headerLine = findHeader(sheet.rows, fields) ?? null;
    const withheld = withheldColumns(sheet.rows, headerLine, fields);
    return {
      position,
      name: sheet.name,
      hidden: sheet.hidden,
      included: false,
      headerLine,
      columns: sheetColumns(sheet.rows, headerLine, fields, withheld),
      rows: sheet.rows.map((row) => ({ ...row, cells: withheld.size === 0 ? row.cells : row.cells.map((cell, index) => keep(cell, index, row.line)) })),
    };

    function keep(cell: Cell | null, index: number, line: number): Cell | null {
      return withheld.has(index) && line !== headerLine ? null : cell;
    }
  });
  // A list of drivers has a name and a phone too. Of several sheets, only those that say the most of what this record needs or is known by start chosen.
  const missing = ({ columns }: PreparedSheet) =>
    fields.filter((field) => (field.required || field.telling) && !columns.some((column) => column.field === field.code)).length;
  const readable = prepared.filter((sheet) => sheet.headerLine !== null && !sheet.hidden);
  const least = Math.min(...readable.map(missing));
  return prepared.map((sheet) => ({ ...sheet, included: readable.includes(sheet) && missing(sheet) === least }));
}
