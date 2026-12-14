import path from "node:path";
import { francs } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers } from "../entries.js";
import { checkXlsx, downloadExport, exportDir } from "../xlsx.js";

/**
 * #750: Money › Entries "Export to Excel". Exports this month's list (and, for
 * a driver or a cashier, their whole list), saves each file, and checks it with
 * tools/verify/xlsx-check.py: sheet names in the UI language, whole-franc
 * amounts, date cells, Entries rows = the rows on screen, Books rows = the
 * API's books view, Check B11/B12 = the Money page's totals, the file name.
 * Files land in VERIFY_EXPORT_DIR when set, else the evidence folder.
 * Read-only. Run: pnpm verify drive flow:excel-export --role finance --lang en [--viewport 390x844]
 */
const flow: DriveScript = async ({ page, account, lang, t, nav, shot, quiet, log, apiGet, evidenceDir }) => {
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  const width = page.viewportSize()?.width ?? 1440;
  const summaryRead = await apiGet("/v1/finance/summary");
  const summary = summaryRead.status === 200 ? (summaryRead.body as { month: string; outMinor: number; inMinor: number }) : undefined;
  const month = summary?.month ?? new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" }).slice(0, 7);
  const dir = exportDir(evidenceDir);
  const listWord = t("ecritures", "entries");
  const wrong: string[] = [];

  // The screen's own totals, where this role has the Money Overview.
  if (summary !== undefined && !phone) {
    await nav("/finance");
    const tile = (metric: string) => page.locator(`[data-metric='${metric}'] [data-slot='metric-value']`).first();
    const shown = await tile("expenses").waitFor({ timeout: 5_000 }).then(
      () => true,
      () => false,
    );
    if (shown) {
      await quiet();
      const expenses = francs((await tile("expenses").textContent()) ?? "");
      const revenue = francs((await tile("revenue").textContent()) ?? "");
      log(`Money Overview tiles: expenses ${expenses}, revenue ${revenue}`);
      if (expenses !== summary.outMinor || revenue !== summary.inMinor) wrong.push(`Overview tiles ${expenses}/${revenue}, API ${summary.outMinor}/${summary.inMinor}`);
    }
  }

  const exportList = async (search: string, suffix: string, totals: boolean) => {
    await nav(`/finance/entries${search}`);
    await page.locator("[data-slot='entries-export'], button:has-text('Filters'), button:has-text('Filtres')").first().waitFor();
    await quiet();
    // An empty month shows the empty state instead of the table: zero rows on screen.
    const hasTable = (await page.locator("[data-slot='data-table']").count()) > 0;
    const screenRows = phone ? undefined : hasTable ? (await listedEntryNumbers(page, t)).length : 0;
    const params = new URLSearchParams(search);
    const apiRows = (await apiEntries(apiGet, params.toString())).length;
    params.set("view", "books");
    const bookRows = (await apiEntries(apiGet, params.toString())).length;
    if (phone) await page.getByRole("button", { name: new RegExp(`^${t("Filtres", "Filters")}`) }).first().click();
    const button = page.locator("[data-slot='entries-export']").first();
    await button.waitFor();
    const label = (await button.textContent())?.trim() ?? "";
    if (label !== t("Exporter vers Excel", "Export to Excel")) wrong.push(`the button reads "${label}"`);
    await shot(`export-${suffix}`, { caption: `${account.username} exports ${search || "the whole list"} at ${width}px`, highlight: button });
    const got = await downloadExport(page, button, t("Préparation du fichier…", "Preparing the file…"), (suggested) =>
      path.join(dir, `${account.username}-${lang}-${width}-${suggested}`),
    );
    log(`download ${got.suggested} → ${got.file}; "Preparing the file…" seen: ${got.sawPreparing}`);
    if (!got.sawPreparing) wrong.push(`no "Preparing the file…" state while ${got.suggested} was prepared`);
    const expectedName = `transports-ngwa-${listWord}-${suffix}.xlsx`;
    if (got.suggested !== expectedName) wrong.push(`file name ${got.suggested}, expected ${expectedName}`);
    const { report, command } = checkXlsx(got.file, {
      lang,
      ...(screenRows === undefined ? {} : { entriesRows: screenRows }),
      booksRows: bookRows,
      ...(totals && summary !== undefined ? { expense: summary.outMinor, revenue: summary.inMinor } : {}),
    });
    log(`$ ${command}`);
    log(
      `file: ${report.entriesRows} entries rows (screen ${screenRows ?? "n/a on phone"}, API ${apiRows}), ${report.booksRows} books rows (API ${bookRows}); ` +
        `Check B11 ${report.check.B11?.value} B12 ${report.check.B12?.value} B13 ${report.check.B13?.value}; recomputed ${JSON.stringify(report.recomputed)}`,
    );
    if (totals && summary !== undefined) log(`Money summary: outMinor ${summary.outMinor}, inMinor ${summary.inMinor}`);
    if (report.entriesRows !== apiRows) wrong.push(`${got.suggested}: ${report.entriesRows} entries rows, API ${apiRows}`);
    for (const failure of report.failures) wrong.push(`${got.suggested}: ${failure}`);
    return report;
  };

  await exportList(`?economicMonth=${month}`, month, true);
  if (account.role === "DRIVER" || account.role === "CASHIER") {
    const all = await exportList("", t("tout", "all"), false);
    const numbers = all.entries.map((row) => String(row.B));
    if (account.role === "CASHIER") {
      const outside = numbers.filter((n) => !n.startsWith("DLA-"));
      log(`cashier file: ${numbers.length} rows, entry numbers outside DLA: ${outside.length}`);
      if (outside.length > 0) wrong.push(`the cashier's file holds entries outside DLA: ${outside.join(", ")}`);
    } else {
      const others = all.entries.filter((row) => row.M !== account.displayName).map((row) => `${String(row.B)} by ${String(row.M)}`);
      log(`driver file: ${numbers.length} rows, recorded by someone else: ${others.length}`);
      if (others.length > 0) wrong.push(`the driver's file holds others' entries: ${others.join(", ")}`);
    }
  }
  if (wrong.length > 0) throw new Error(`the export is wrong:\n- ${wrong.join("\n- ")}`);
};

export default flow;
