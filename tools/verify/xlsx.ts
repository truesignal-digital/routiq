import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Locator, Page } from "playwright-core";
import { REPO_ROOT } from "./slot.js";

/** What tools/verify/xlsx-check.py prints for one export. */
export interface XlsxReport {
  file: string;
  sheets: string[];
  calcPr: string | null;
  entriesRows: number;
  booksRows: number;
  entries: Array<Record<string, string | number | boolean | null>>;
  check: Record<string, { value: string | number | null; formula: string | null; cached: boolean }>;
  recomputed: Record<string, number>;
  failures: string[];
}

export interface XlsxExpect {
  lang: "en" | "fr";
  entriesRows?: number;
  booksRows?: number;
  expense?: number;
  revenue?: number;
}

/** Where downloads land: VERIFY_EXPORT_DIR when set, else the run's evidence folder. */
export function exportDir(evidenceDir: string): string {
  const dir = process.env.VERIFY_EXPORT_DIR ?? path.join(evidenceDir, "exports");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Clicks an "Export to Excel" button and saves the file. The export request is
 * held for 1.5 s so the button's "Preparing the file…" state can be read.
 */
export async function downloadExport(
  page: Page,
  button: Locator,
  preparing: string,
  saveTo: (suggested: string) => string,
): Promise<{ file: string; suggested: string; sawPreparing: boolean }> {
  const hold = /\/v1\/finance\/entries\/export/;
  await page.route(hold, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue();
  });
  try {
    const download = page.waitForEvent("download", { timeout: 30_000 });
    await button.click();
    const sawPreparing = await page
      .getByRole("button", { name: preparing })
      .first()
      .waitFor({ timeout: 1_400 })
      .then(
        () => true,
        () => false,
      );
    const done = await download;
    const failure = await done.failure();
    if (failure !== null) throw new Error(`download failed: ${failure}`);
    const suggested = done.suggestedFilename();
    const file = saveTo(suggested);
    await done.saveAs(file);
    return { file, suggested, sawPreparing };
  } finally {
    await page.unroute(hold);
  }
}

/** What the export's builder writes, whatever the rows: sheet names, header rows, the Check sheet's formulas. */
export interface XlsxLayout {
  sheets: string[];
  headers: Record<string, { row: number; cells: string[] }>;
  formulas: Record<string, string>;
  words: { expense: string; revenue: string; yes: string };
}

type BuiltCell = { value?: unknown } | null | undefined;
interface Builder {
  buildWorkbook: (
    words: unknown,
    head: Record<string, string>,
    entries: [],
    totals: { expenseMinor: bigint; revenueMinor: bigint },
  ) => Array<{ sheet: string; data: BuiltCell[][] }>;
  CHECK_ROWS: { table: number; expenses: number; revenue: number; net: number; matches: number };
}
type Words = Record<"en" | "fr", { direction: { EXPENSE: string; REVENUE: string }; yes: string }>;

const BUILDER_DIR = path.join(REPO_ROOT, "apps/api/src/reads/entries-export");

/** Runs the export's own builder on an empty list, so the check compares the file with the source, not with a copy of its text. */
export async function exportLayout(lang: "en" | "fr"): Promise<XlsxLayout> {
  const { buildWorkbook, CHECK_ROWS } = (await import(pathToFileURL(path.join(BUILDER_DIR, "workbook.ts")).href)) as Builder;
  const { EXPORT_WORDS } = (await import(pathToFileURL(path.join(BUILDER_DIR, "words.ts")).href)) as { EXPORT_WORDS: Words };
  const words = EXPORT_WORDS[lang];
  const head = { company: "", list: "", period: "", branch: "", filters: "", exportedOn: "2026-01-01", currency: "XAF" };
  const [entries, books, check] = buildWorkbook(words, head, [], { expenseMinor: 0n, revenueMinor: 0n });
  if (entries === undefined || books === undefined || check === undefined) throw new Error("buildWorkbook returned fewer than three sheets");
  const textOf = (cell: BuiltCell) => (typeof cell?.value === "string" ? cell.value : "");
  const row = (sheet: { data: BuiltCell[][] }, n: number) => (sheet.data[n - 1] ?? []).map(textOf);
  const formulas: Record<string, string> = {};
  for (const n of [CHECK_ROWS.expenses, CHECK_ROWS.revenue, CHECK_ROWS.net]) {
    const cells = row(check, n);
    for (const [i, col] of ["C", "D", "E"].entries()) formulas[`${col}${n}`] = cells[i + 2] ?? "";
  }
  formulas[`B${CHECK_ROWS.matches}`] = row(check, CHECK_ROWS.matches)[1] ?? "";
  return {
    sheets: [entries.sheet, books.sheet, check.sheet],
    headers: {
      [entries.sheet]: { row: 1, cells: row(entries, 1) },
      [books.sheet]: { row: 1, cells: row(books, 1) },
      [check.sheet]: { row: CHECK_ROWS.table, cells: row(check, CHECK_ROWS.table) },
    },
    formulas,
    words: { expense: words.direction.EXPENSE, revenue: words.direction.REVENUE, yes: words.yes },
  };
}

/** Runs the stdlib parser on a file against the builder's layout; returns its report and the command line. */
export async function checkXlsx(file: string, expect: XlsxExpect): Promise<{ report: XlsxReport; command: string }> {
  const layout = await exportLayout(expect.lang);
  const args = ["-I", path.join(REPO_ROOT, "tools/verify/xlsx-check.py"), file, "--expect", JSON.stringify(layout)];
  if (expect.entriesRows !== undefined) args.push("--entries-rows", String(expect.entriesRows));
  if (expect.booksRows !== undefined) args.push("--books-rows", String(expect.booksRows));
  if (expect.expense !== undefined) args.push("--expense", String(expect.expense));
  if (expect.revenue !== undefined) args.push("--revenue", String(expect.revenue));
  const command = `python3 ${args.join(" ").replace(JSON.stringify(layout), `'<workbook.ts layout, ${expect.lang}>'`)}`;
  let out: string;
  try {
    out = execFileSync("python3", args, { encoding: "utf8" });
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    if (stdout === undefined || stdout === "") throw error;
    out = stdout;
  }
  return { report: JSON.parse(out) as XlsxReport, command };
}
