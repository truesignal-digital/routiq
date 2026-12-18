import path from "node:path";
import { pathToFileURL } from "node:url";
import { francs, readAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers, type ListedEntry } from "../entries.js";
import { REPO_ROOT } from "../slot.js";
import { checkXlsx, downloadExport, exportDir } from "../xlsx.js";

/**
 * #750: Money › Entries "Export to Excel". Exports this month's list (and, for
 * a driver or a cashier, their whole list), saves each file, and checks it with
 * tools/verify/xlsx-check.py against the export's own builder: sheet names,
 * header rows and Check formulas in the UI language, an amount on every row,
 * date cells, Entries rows = the rows on screen and the API's, Books rows = the
 * API's books view, the file name.
 * Totals: where the role has the Money Overview (MONEY_OVERVIEW_READER_ROLES),
 * GET /v1/finance/overview, read through the web app's /v1 proxy like the
 * screen's own read, must answer 200; the expenses and revenue tiles are read
 * off the screen, must equal it, and the month file's Check B11/B12 must equal
 * the tiles. A tile that never shows fails.
 * Every other file's B11/B12 must equal the posted rows of the API's books view
 * for the same query. A cashier's file must name the cashier's branch in Check B5
 * and hold only entries the director's list places in that branch.
 * Files land in VERIFY_EXPORT_DIR when set, else the evidence folder.
 * Read-only. Run: pnpm verify drive flow:excel-export --role finance --lang en [--viewport 390x844]
 */
type Entry = ListedEntry & { direction: "EXPENSE" | "REVENUE"; currency: string; branchId: string };
interface Totals {
  expense: number;
  revenue: number;
}

const LEDGER = new Set(["POSTED", "REVERSED"]);
const fcfa = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} FCFA`;

const flow: DriveScript = async ({ page, account, lang, t, nav, shot, quiet, log, apiGet, evidenceDir, state }) => {
  const width = page.viewportSize()?.width ?? 1440;
  const phone = width < 768;
  const rolesFile = pathToFileURL(path.join(REPO_ROOT, "packages/contracts/src/roles.ts")).href;
  const { MONEY_OVERVIEW_READER_ROLES } = (await import(rolesFile)) as { MONEY_OVERVIEW_READER_ROLES: readonly string[] };
  const hasOverview = MONEY_OVERVIEW_READER_ROLES.includes(account.role);
  const overviewRead = await page.evaluate(async () => {
    const raw = window.localStorage.getItem("routiq.sessions.v1");
    const parsed = raw === null ? {} : (JSON.parse(raw) as { activeKey?: string; sessions?: Record<string, { token?: string }> });
    const token = parsed.activeKey === undefined ? undefined : parsed.sessions?.[parsed.activeKey]?.token;
    const res = await fetch("/v1/finance/overview", { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } });
    const text = await res.text();
    return { status: res.status, text };
  });
  if (hasOverview && overviewRead.status !== 200) {
    throw new Error(`GET /v1/finance/overview answered ${overviewRead.status} for ${account.role}, a role with the Money Overview, so its tiles cannot be checked: ${overviewRead.text.slice(0, 200)}`);
  }
  const overview = hasOverview
    ? (JSON.parse(overviewRead.text) as { currency: string; period: { from: string; expenseMinor: number; revenueMinor: number } })
    : undefined;
  const month = overview?.period.from.slice(0, 7) ?? new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" }).slice(0, 7);
  const currency = overview?.currency ?? "XAF";
  const dir = exportDir(evidenceDir);
  const listWord = t("ecritures", "entries");
  const wrong: string[] = [];
  log(`GET /v1/finance/overview → ${overviewRead.status} (${account.role} ${hasOverview ? "has" : "has no"} Money Overview)${overview === undefined ? "" : `: expenseMinor ${overview.period.expenseMinor}, revenueMinor ${overview.period.revenueMinor} from ${overview.period.from}`}`);

  // The screen's own totals, where this role can read the Money Overview.
  let tiles: Totals | undefined;
  if (overview !== undefined) {
    await nav("/finance");
    const tile = (metric: string) => page.locator(`[data-metric='${metric}'] [data-slot='metric-value']`).first();
    const shown = await tile("expenses").waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false,
    );
    if (!shown) {
      wrong.push(`the Money Overview expenses tile never showed at ${width}px, though GET /v1/finance/overview answered 200`);
    } else {
      await quiet();
      const expenseText = (await tile("expenses").textContent()) ?? "";
      const revenueText = (await tile("revenue").textContent()) ?? "";
      tiles = { expense: francs(expenseText), revenue: francs(revenueText) };
      log(`Money Overview tiles read "${expenseText}" / "${revenueText}" → expenses ${tiles.expense}, revenue ${tiles.revenue}`);
      if (tiles.expense !== overview.period.expenseMinor || tiles.revenue !== overview.period.revenueMinor) {
        wrong.push(`Overview tiles show ${tiles.expense}/${tiles.revenue}, GET /v1/finance/overview says ${overview.period.expenseMinor}/${overview.period.revenueMinor}`);
      }
      await shot("overview-tiles", { caption: `Money Overview this month: ${fcfa(tiles.expense)} expenses, ${fcfa(tiles.revenue)} revenue`, highlight: tile("expenses") });
    }
  }

  const ledgerTotals = (entries: Entry[]): Totals => {
    const sum = (direction: Entry["direction"]) =>
      entries.filter((e) => e.direction === direction && e.currency === currency && LEDGER.has(e.status)).reduce((n, e) => n + e.amountMinor, 0);
    return { expense: sum("EXPENSE"), revenue: sum("REVENUE") };
  };

  const exportList = async (search: string, suffix: string, screenTotals: Totals | undefined) => {
    await nav(`/finance/entries${search}`);
    await page.locator("[data-slot='entries-export'], button:has-text('Filters'), button:has-text('Filtres')").first().waitFor();
    await quiet();
    // An empty month shows the empty state instead of the table: zero rows on screen.
    const hasTable = (await page.locator("[data-slot='data-table']").count()) > 0;
    const screenRows = phone ? undefined : hasTable ? (await listedEntryNumbers(page, t)).length : 0;
    const params = new URLSearchParams(search);
    const listed = await apiEntries(apiGet, params.toString());
    params.set("view", "books");
    // The books view holds every signed row (a cancellation is its own row), so its posted rows sum to the totals.
    const books = (await apiEntries(apiGet, params.toString())) as Entry[];
    const bookRows = books.length;
    const fromApi = ledgerTotals(books);
    const totals = screenTotals ?? fromApi;
    const button = page.locator("[data-slot='entries-export']").first();
    // On a phone the button sits in the filter sheet. The sheet stays open after an
    // export and through the next list's address, covering the Filters button (#783),
    // so open it only when it is closed.
    const sheetOpen = phone && (await page.locator("[data-slot='data-table-filters']").isVisible());
    if (phone && !sheetOpen) await page.getByRole("button", { name: new RegExp(`^${t("Filtres", "Filters")}`) }).first().click();
    if (phone) log(`filter sheet ${sheetOpen ? "already open" : "opened"} for ${search === "" ? "the whole list" : search}`);
    await button.waitFor();
    const label = (await button.textContent())?.trim() ?? "";
    if (label !== t("Exporter vers Excel", "Export to Excel")) wrong.push(`the button reads "${label}"`);
    const listName = search === "" ? "the whole entries list" : `the entries of ${monthName}`;
    await shot(`export-${suffix}`, { caption: `${account.displayName} exports ${listName} to Excel`, highlight: button });
    const got = await downloadExport(page, button, t("Préparation du fichier…", "Preparing the file…"), (suggested) =>
      path.join(dir, `${account.username}-${lang}-${width}-${suggested}`),
    );
    log(`download ${got.suggested} → ${got.file}; "Preparing the file…" seen: ${got.sawPreparing}`);
    if (!got.sawPreparing) wrong.push(`no "Preparing the file…" state while ${got.suggested} was prepared`);
    const expectedName = `transports-ngwa-${listWord}-${suffix}.xlsx`;
    if (got.suggested !== expectedName) wrong.push(`file name ${got.suggested}, expected ${expectedName}`);
    const { report, command } = await checkXlsx(got.file, {
      lang,
      entriesRows: screenRows ?? listed.length,
      booksRows: bookRows,
      expense: totals.expense,
      revenue: totals.revenue,
    });
    log(`$ ${command}`);
    log(
      `file: ${report.entriesRows} entries rows (screen ${screenRows ?? "n/a on phone"}, API ${listed.length}), ${report.booksRows} books rows (API ${bookRows}); ` +
        `Check B5 ${report.check.B5?.value} B11 ${report.check.B11?.value} B12 ${report.check.B12?.value} B13 ${report.check.B13?.value}; recomputed ${JSON.stringify(report.recomputed)}`,
    );
    log(`expected B11/B12 ${totals.expense}/${totals.revenue} from ${screenTotals === undefined ? "the API books view's posted rows" : "the Overview tiles"}; API books view's posted rows ${fromApi.expense}/${fromApi.revenue}`);
    if (report.entriesRows !== listed.length) wrong.push(`${got.suggested}: ${report.entriesRows} entries rows, API ${listed.length}`);
    for (const failure of report.failures) wrong.push(`${got.suggested}: ${failure}`);
    const fileOk = report.failures.length === 0 && report.entriesRows === listed.length;
    // The app shows nothing once the file is saved, so the caption carries the file check's result.
    await shot(`saved-${suffix}`, {
      caption: fileOk
        ? `The app shows no message once the file is saved. The file check passed: ${report.entriesRows} entries, and its totals match ${screenTotals === undefined ? "the books" : "Money"}: ${fcfa(totals.expense)} expenses, ${fcfa(totals.revenue)} revenue`
        : `The app shows no message once the file is saved. The file check failed`,
    });
    return report;
  };

  const monthName = new Date(`${month}-01T12:00:00Z`).toLocaleDateString(lang === "en" ? "en-GB" : "fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
  await exportList(`?economicMonth=${month}`, month, tiles);
  if (account.role === "DRIVER" || account.role === "CASHIER") {
    const all = await exportList("", t("tout", "all"), undefined);
    const numbers = all.entries.map((row) => String(row.B));
    if (numbers.length === 0) wrong.push(`the ${account.role.toLowerCase()}'s whole-list file has no rows`);
    if (account.role === "CASHIER") {
      const branchRead = await readAs(state, "director", "/v1/branches");
      const branches = (branchRead.body as { items: Array<{ id: string; code: string; name: string }> }).items;
      const own = branches.filter((b) => account.branches !== "ALL" && account.branches.includes(b.code));
      const ownIds = new Set(own.map((b) => b.id));
      const everyEntry = (await apiEntries((route) => readAs(state, "director", route), "")) as Entry[];
      const branchOf = new Map(everyEntry.map((e) => [e.entryNumber, e.branchId]));
      const outside = numbers.filter((n) => !ownIds.has(branchOf.get(n) ?? ""));
      const b5 = String(all.check.B5?.value ?? "");
      log(`cashier file: Check B5 "${b5}", ${numbers.length} rows, rows whose entry the director's list places outside ${own.map((b) => b.name).join(", ")}: ${outside.length}`);
      if (own.length !== 1 || b5 !== own[0]?.name) wrong.push(`the cashier's file names branch "${b5}" in Check B5, expected ${own.map((b) => b.name).join(", ")}`);
      if (outside.length > 0) wrong.push(`the cashier's file holds entries outside ${own.map((b) => b.code).join(", ")}: ${outside.join(", ")}`);
    } else {
      const others = all.entries.filter((row) => row.M !== account.displayName).map((row) => `${String(row.B)} by ${String(row.M)}`);
      log(`driver file: ${numbers.length} rows, recorded by someone else: ${others.length}`);
      if (others.length > 0) wrong.push(`the driver's file holds others' entries: ${others.join(", ")}`);
    }
  }
  if (wrong.length > 0) throw new Error(`the export is wrong: ${wrong.join(" | ")}`);
};

export default flow;
