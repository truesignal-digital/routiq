import type { Column } from "@tanstack/react-table";
import type { DataTableColumn, DataTableExport, DataTableExportValue } from "./data-table";

/** The most rows one file holds, as the Money export (#429). */
export const TABLE_EXPORT_ROW_LIMIT = 5000;

/**
 * The day of an ISO date or instant, as a spreadsheet date. An instant counts
 * on the day the screen shows it, not on its UTC day.
 */
export function exportDay(iso: string | null | undefined): Date | null {
  if (iso?.includes("T")) {
    const moment = new Date(iso);
    return Number.isNaN(moment.getTime())
      ? null
      : new Date(Date.UTC(moment.getFullYear(), moment.getMonth(), moment.getDate()));
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return day === null ? null : new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
}

/** An instant with its time to the minute, as the screen's clock reads it. */
export function exportMoment(iso: string | null | undefined): Date | null {
  const moment = new Date(iso ?? "");
  return Number.isNaN(moment.getTime())
    ? null
    : new Date(Date.UTC(moment.getFullYear(), moment.getMonth(), moment.getDate(), moment.getHours(), moment.getMinutes()));
}

interface Pages<TPage> {
  pages: readonly TPage[];
}
interface PagedQuery<TPage> {
  data?: Pages<TPage> | undefined;
  hasNextPage: boolean;
  fetchNextPage: () => Promise<{ data?: Pages<TPage> | undefined; hasNextPage: boolean; isError: boolean }>;
}

/**
 * Every row of a keyset list, through the same read the screen uses, so the
 * file holds what this person may see and nothing else. Throws when a page
 * fails: a file that silently stops halfway would pass for the whole list.
 */
export function everyPage<TData>(query: PagedQuery<{ items: readonly TData[] }>): Promise<TData[]> {
  return everyRow(query, (page) => page.items);
}

/** `everyPage` for a read whose pages name their rows otherwise, or a screen that shows only some of them. */
export async function everyRow<TPage, TData>(
  query: PagedQuery<TPage>,
  rowsOf: (page: TPage) => readonly TData[],
): Promise<TData[]> {
  let { data, hasNextPage } = query;
  // A filter just changed and its rows are still coming: an empty file would pass for "none".
  if (data === undefined) throw new Error("EXPORT_PAGE_FAILED");
  const count = () => data?.pages.reduce((sum, page) => sum + rowsOf(page).length, 0) ?? 0;
  while (hasNextPage && count() < TABLE_EXPORT_ROW_LIMIT) {
    const next = await query.fetchNextPage();
    if (next.isError) throw new Error("EXPORT_PAGE_FAILED");
    ({ data, hasNextPage } = next);
  }
  if (hasNextPage || count() > TABLE_EXPORT_ROW_LIMIT) throw new Error("EXPORT_TOO_LARGE");
  return data?.pages.flatMap((page) => [...rowsOf(page)]) ?? [];
}

type SheetValue = DataTableExportValue;

/** One header row, then one row per record; a column with nothing to export is left out. */
export function sheetRows<TData>(
  columns: readonly { label: string; read: (row: TData, index: number) => SheetValue }[],
  rows: readonly TData[],
): { labels: string[]; values: SheetValue[][] } {
  return {
    labels: columns.map((column) => column.label),
    values: rows.map((row, index) => columns.map((column) => column.read(row, index))),
  };
}

const plain = (value: unknown): SheetValue =>
  typeof value === "string" || typeof value === "number" || value instanceof Date ? value : null;

/** The columns on screen, in their order, each with how it reads a row. */
export function exportColumns<TData>(columns: readonly Column<TData>[], label: (column: Column<TData>) => string) {
  return columns.flatMap((column) => {
    const meta = (column.columnDef as DataTableColumn<TData>).meta as DataTableColumn<TData>["meta"] | undefined;
    if (meta === undefined || meta.exportValue === false) return [];
    const { exportValue } = meta;
    if (typeof exportValue === "object") {
      return exportValue.map((part) => ({ label: part.label, read: (row: TData) => part.value(row) }));
    }
    if (exportValue !== undefined) return [{ label: label(column), read: (row: TData) => exportValue(row) }];
    const { accessorFn } = column;
    if (accessorFn === undefined) {
      // Left out in silence, the file would lack a column the person sees.
      if (import.meta.env.DEV) throw new Error(`Column "${column.id}" needs meta.exportValue: a value for the file, or false.`);
      return [];
    }
    return [{ label: label(column), read: (row: TData, index: number) => plain(accessorFn(row, index)) }];
  });
}

const hasTime = (value: SheetValue) =>
  value instanceof Date && (value.getUTCHours() !== 0 || value.getUTCMinutes() !== 0);

/** One look per column, from what its cells hold: whole numbers get no stray decimal point. */
function columnFormat(cells: readonly SheetValue[]): { date: string; number: string; dateWidth: number } {
  const timed = cells.some(hasTime);
  return {
    date: timed ? "dd/mm/yyyy hh:mm" : "dd/mm/yyyy",
    dateWidth: timed ? 16 : 10,
    number: cells.some((cell) => typeof cell === "number" && !Number.isInteger(cell)) ? "#,##0.00" : "#,##0",
  };
}

const MAX_WIDTH = 48;

function cellWidth(value: SheetValue, dateWidth: number): number {
  if (value instanceof Date) return dateWidth;
  if (typeof value === "number") {
    const whole = String(Math.trunc(Math.abs(value))).length;
    return String(value).length + Math.floor((whole - 1) / 3);
  }
  return value?.length ?? 0;
}

export async function downloadTable<TData>(
  exportAs: DataTableExport<TData>,
  columns: ReturnType<typeof exportColumns<TData>>,
  loaded: readonly TData[],
): Promise<string> {
  const rows = exportAs.loadAll === undefined ? loaded : await exportAs.loadAll();
  if (rows.length > TABLE_EXPORT_ROW_LIMIT) throw new Error("EXPORT_TOO_LARGE");
  const { labels, values } = sheetRows(columns, rows);
  const formats = labels.map((_, index) => columnFormat(values.map((row) => row[index] ?? null)));
  const widths = labels.map((label, index) =>
    values.reduce(
      (widest, row) => Math.max(widest, cellWidth(row[index] ?? null, formats[index]?.dateWidth ?? 10)),
      Math.max(label.length, 8),
    ),
  );
  // The writer loads when someone exports, not with every list.
  const { default: writeExcelFile } = await import("write-excel-file/browser");
  const today = new Date();
  const stamp = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((part) => String(part).padStart(2, "0"));
  const fileName = `${exportAs.fileName}-${stamp.join("-")}.xlsx`;
  await writeExcelFile(
    [
      // Over its figures, a heading lines up with them.
      labels.map((value, index) => ({
        value,
        type: String,
        fontWeight: "bold" as const,
        ...(values.some((row) => typeof row[index] === "number") ? { align: "right" as const } : {}),
      })),
      ...values.map((row) =>
        row.map((value, index) => {
          if (value === null || value === "") return null;
          if (value instanceof Date) return { value, type: Date, format: formats[index]?.date ?? "dd/mm/yyyy", align: "left" as const };
          if (typeof value === "number") return { value, type: Number, format: formats[index]?.number ?? "#,##0" };
          return { value, type: String };
        }),
      ),
    ],
    {
      columns: widths.map((width) => ({ width: Math.min(MAX_WIDTH, width) + 2 })),
      stickyRowsCount: 1,
    },
  ).toFile(fileName);
  return fileName;
}
