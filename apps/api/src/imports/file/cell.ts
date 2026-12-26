/** One cell as the file holds it. Stored as is on the import row and never changed. */
export type Cell =
  | { kind: "text"; text: string }
  | { kind: "number"; number: number }
  | { kind: "date"; date: string; time?: string }
  /** The spreadsheet itself shows an error there, such as #REF!. */
  | { kind: "error"; text: string }
  /** A formula saved without its result. The value is unknown, not zero. */
  | { kind: "uncalculated" };

export interface SheetRow {
  /** The row number the person sees when they open the file in Excel. */
  line: number;
  hidden: boolean;
  cells: (Cell | null)[];
}

export interface Sheet {
  name: string;
  hidden: boolean;
  /** Rows with at least one filled cell, in file order. */
  rows: SheetRow[];
}

export const MAX_SHEET_ROWS = 2000;
export const MAX_COLUMNS = 200;
export const MAX_SHEETS = 40;
/** What a file may hold once it is opened, so a small one cannot fill the memory or the database. */
export const MAX_OPENED_BYTES = 40_000_000;
/** What a cell takes up in the database besides its text. */
const CELL_BYTES = 30;

export type ImportFileProblem =
  | "IMPORT_FILE_OLD_FORMAT"
  | "IMPORT_FILE_PASSWORD"
  | "IMPORT_FILE_UNREADABLE"
  | "IMPORT_FILE_EMPTY"
  | "IMPORT_FILE_TOO_LARGE";

export class ImportFileError extends Error {
  constructor(
    readonly code: ImportFileProblem,
    readonly metadata: Record<string, string | number> = {},
  ) {
    super(code);
    this.name = "ImportFileError";
  }
}

/** Refused, never cut short: a file with rows missing would look complete. */
export function assertWithinLimits(sheet: Sheet): void {
  if (sheet.rows.length > MAX_SHEET_ROWS) {
    throw new ImportFileError("IMPORT_FILE_TOO_LARGE", {
      sheet: sheet.name,
      rows: sheet.rows.length,
      maxRows: MAX_SHEET_ROWS,
    });
  }
  const columns = sheet.rows.reduce((most, row) => Math.max(most, row.cells.length), 0);
  if (columns > MAX_COLUMNS) {
    throw new ImportFileError("IMPORT_FILE_TOO_LARGE", { sheet: sheet.name, columns, maxColumns: MAX_COLUMNS });
  }
}

/** An Excel file writes a text once, however many cells show it. An import keeps it for every one of them. */
export function assertStorable(sheets: readonly Sheet[]): void {
  let bytes = 0;
  for (const sheet of sheets) {
    for (const row of sheet.rows) {
      for (const cell of row.cells) {
        bytes += CELL_BYTES + (cell !== null && "text" in cell ? Buffer.byteLength(cell.text) : 0);
        if (bytes > MAX_OPENED_BYTES) {
          throw new ImportFileError("IMPORT_FILE_TOO_LARGE", { maxMegabytes: MAX_OPENED_BYTES / 1_000_000 });
        }
      }
    }
  }
}

/** Without the characters the database refuses: the null character, and half of a surrogate pair. */
export function storableText(text: string): string {
  return text.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "");
}

export function textCell(text: string): Cell | null {
  const trimmed = storableText(text).replace(/^[\s\u00a0\u202f]+|[\s\u00a0\u202f]+$/g, "");
  return trimmed === "" ? null : { kind: "text", text: trimmed };
}

/** Removes empty cells at the end, so a row is as long as what it holds. */
export function trimRow(cells: (Cell | null)[]): (Cell | null)[] {
  let end = cells.length;
  while (end > 0 && cells[end - 1] == null) end -= 1;
  return Array.from({ length: end }, (_, index) => cells[index] ?? null);
}
