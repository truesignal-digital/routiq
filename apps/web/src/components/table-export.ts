import type { Column } from "@tanstack/react-table";
import type { DataTableColumn, DataTableExport, DataTableExportValue } from "./data-table";

/** The most rows one file holds, as the Money export (#429). */
export const TABLE_EXPORT_ROW_LIMIT = 5000;

/** The day of an ISO date or instant, as a spreadsheet date. */
export function exportDay(iso: string | null | undefined): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return day === null ? null : new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
}

interface Pages<TData> {
  pages: readonly { items: readonly TData[] }[];
}
interface PagedQuery<TData> {
  data?: Pages<TData> | undefined;
  hasNextPage: boolean;
  fetchNextPage: () => Promise<{ data?: Pages<TData> | undefined; hasNextPage: boolean; isError: boolean }>;
}

/**
 * Every row of a keyset list, through the same read the screen uses, so the
 * file holds what this person may see and nothing else. Throws when a page
 * fails: a file that silently stops halfway would pass for the whole list.
 */
export async function everyPage<TData>(query: PagedQuery<TData>): Promise<TData[]> {
  let { data, hasNextPage } = query;
  const count = () => data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? 0;
  while (hasNextPage && count() < TABLE_EXPORT_ROW_LIMIT) {
    const next = await query.fetchNextPage();
    if (next.isError) throw new Error("EXPORT_PAGE_FAILED");
    ({ data, hasNextPage } = next);
  }
  if (hasNextPage || count() > TABLE_EXPORT_ROW_LIMIT) throw new Error("EXPORT_TOO_LARGE");
  return data?.pages.flatMap((page) => [...page.items]) ?? [];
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
    if (exportValue !== undefined) return [{ label: label(column), read: (row: TData) => exportValue(row) }];
    const { accessorFn } = column;
    if (accessorFn === undefined) return [];
    return [{ label: label(column), read: (row: TData, index: number) => plain(accessorFn(row, index)) }];
  });
}

export async function downloadTable<TData>(
  exportAs: DataTableExport<TData>,
  columns: ReturnType<typeof exportColumns<TData>>,
  loaded: readonly TData[],
): Promise<string> {
  const rows = exportAs.loadAll === undefined ? loaded : await exportAs.loadAll();
  const { labels, values } = sheetRows(columns, rows);
  // The writer loads when someone exports, not with every list.
  const { default: writeExcelFile } = await import("write-excel-file/browser");
  const today = new Date();
  const stamp = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((part) => String(part).padStart(2, "0"));
  const fileName = `${exportAs.fileName}-${stamp.join("-")}.xlsx`;
  await writeExcelFile(
    [
      labels.map((value) => ({ value, type: String, fontWeight: "bold" as const })),
      ...values.map((row) =>
        row.map((value) => {
          if (value === null || value === "") return null;
          if (value instanceof Date) return { value, type: Date, format: "dd/mm/yyyy" };
          if (typeof value === "number") return { value, type: Number, format: "#,##0.##" };
          return { value, type: String };
        }),
      ),
    ],
    {
      columns: labels.map((label, index) => ({
        width: Math.min(48, Math.max(label.length, 12, ...values.slice(0, 200).map((row) => String(row[index] ?? "").slice(0, 48).length)) + 2),
      })),
      stickyRowsCount: 1,
    },
  ).toFile(fileName);
  return fileName;
}
