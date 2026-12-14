import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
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

/** Runs the stdlib parser on a file; returns its report and the exact command line. */
export function checkXlsx(file: string, expect: XlsxExpect): { report: XlsxReport; command: string } {
  const args = ["-I", path.join(REPO_ROOT, "tools/verify/xlsx-check.py"), file, "--lang", expect.lang];
  if (expect.entriesRows !== undefined) args.push("--entries-rows", String(expect.entriesRows));
  if (expect.booksRows !== undefined) args.push("--books-rows", String(expect.booksRows));
  if (expect.expense !== undefined) args.push("--expense", String(expect.expense));
  if (expect.revenue !== undefined) args.push("--revenue", String(expect.revenue));
  const command = `python3 ${args.join(" ")}`;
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
