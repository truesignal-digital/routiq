import path from "node:path";
import { commandAs, francs } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { apiEntries } from "../entries.js";
import { openListActions } from "../list-toolbar.js";
import { checkXlsx, downloadExport, exportDir } from "../xlsx.js";
import { panelStep } from "../report-problem.js";

/**
 * #750, a cancellation that lands in a later month, on VH001 as Finance. Locks
 * the repair's month (the seed dates the 85,000 repair 30 days back), reads the
 * next month's Posted tile (E0), cancels the repair from its panel, reads the
 * tile again (E1), then exports both months from the vehicle's Money tab:
 * - E1 = E0 − 85,000 = the API's posted expense for that month;
 * - the later month's file holds "Cancellation of entry <n>" at −85,000 and its
 *   Check B11 = E1;
 * - the repair month's file shows the repair as "Cancelled in <later month>",
 *   still counting 85,000 there.
 * Both files' Check B11/B12 must equal the API's posted totals for their month,
 * and their row counts the API's list and books view.
 * Mutates the slot (a lock and a cancellation); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:excel-cross-month --role finance --lang en
 */
const flow: DriveScript = async ({ page, account, lang, t, nav, shot, quiet, log, apiGet, evidenceDir, state }) => {
  const assets = await apiGet("/v1/assets?limit=100");
  const truck = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find(
    (asset) => asset.assetCode === "VH001",
  );
  if (truck === undefined) throw new Error(`GET /v1/assets → ${assets.status}, no VH001 (reseed?)`);
  const ledger = await apiEntries(apiGet, `assetId=${truck.id}&status=POSTED`);
  const repair = ledger.find((entry) => entry.reversesEntryId === null && !entry.economicDate.startsWith("2026-07"));
  if (repair === undefined) throw new Error("VH001 has no posted repair outside July (already cancelled? reseed)");
  const repairMonth = repair.economicDate.slice(0, 7);
  const next = new Date(`${repairMonth}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const laterMonth = next.toISOString().slice(0, 7);
  const monthName = (month: string) =>
    new Intl.DateTimeFormat(t("fr-FR", "en-GB"), { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
  log(`VH001 repair ${repair.entryNumber}: ${repair.amountMinor} dated ${repair.economicDate}; later month ${laterMonth}`);

  // (1) Lock the repair's month through the real command, as Finance.
  const periods = await apiGet("/v1/finance/periods");
  const period = ((periods.body as { periods?: Array<{ periodCode: string; status: string; rowVersion: number }> }).periods ?? []).find(
    (row) => row.periodCode === repairMonth,
  );
  if (period === undefined) throw new Error(`no period ${repairMonth} in GET /v1/finance/periods`);
  if (period.status !== "LOCKED") {
    const lock = await commandAs(state, account.username, "lock-period", { periodCode: repairMonth }, period.rowVersion);
    log(`lock-period ${repairMonth} → ${lock.status}`);
    if (lock.status !== 200) throw new Error(`lock-period ${repairMonth} → ${lock.status} ${JSON.stringify(lock.body)}`);
  }

  const wrong: string[] = [];
  const postedTile = page.locator("[data-metric='posted'] [data-slot='metric-value']").first();
  const readPosted = async (label: string) => {
    await nav(`/assets/${truck.id}/money?period=${laterMonth}`);
    await postedTile.waitFor();
    await quiet();
    const value = francs((await postedTile.textContent()) ?? "");
    await shot(label, { caption: `VH001 · ${monthName(laterMonth)}: Posted expenses read ${value} FCFA`, highlight: postedTile });
    return value;
  };

  // (2) E0.
  const e0 = await readPosted("later-month-before");
  log(`E0 (${laterMonth} Posted tile before the cancellation): ${e0}`);

  // (3) Cancel the repair from its panel.
  await nav(`/assets/${truck.id}/money?period=${repairMonth}&panel=entry:${repair.id}`);
  const panel = page.getByRole("dialog").filter({ hasText: repair.entryNumber });
  await panel.waitFor();
  await quiet();
  const cancel = t("Annuler l'écriture", "Cancel entry");
  await (await panelStep({ page, t }, panel, cancel)).click();
  const form = page.getByRole("dialog").filter({ has: page.getByRole("radio") });
  await form.getByRole("radio", { name: t("Saisie en double", "Entered twice") }).click();
  await form.getByRole("button", { name: cancel, exact: true }).click();
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const read = await apiGet(`/v1/finance/entries/${repair.id}`);
    if ((read.body as { status?: string }).status === "REVERSED") break;
    if (attempt === 29) throw new Error(`${repair.entryNumber} is not REVERSED after Cancel entry`);
    await page.waitForTimeout(500);
  }
  log(`cancelled ${repair.entryNumber} from its panel`);

  // (4) E1, and the API's number for the same month.
  const e1 = await readPosted("later-month-after");
  const finance = await apiGet(`/v1/assets/${truck.id}/finance?periodCode=${laterMonth}`);
  const apiPosted = (finance.body as { posted?: { expenseMinor: number; revenueMinor: number } }).posted;
  log(`E1 ${e1}; E0 − E1 = ${e0 - e1}; API posted.expenseMinor ${apiPosted?.expenseMinor}, revenueMinor ${apiPosted?.revenueMinor}`);
  if (e0 - e1 !== repair.amountMinor) wrong.push(`E0 ${e0} − E1 ${e1} = ${e0 - e1}, expected ${repair.amountMinor}`);
  if (apiPosted?.expenseMinor !== e1) wrong.push(`the tile reads ${e1}, the API ${apiPosted?.expenseMinor ?? finance.status}`);

  // (5) Export both months from the vehicle's Money tab.
  const dir = exportDir(evidenceDir);
  const postedIn = async (month: string) => {
    const read = await apiGet(`/v1/assets/${truck.id}/finance?periodCode=${month}`);
    const posted = (read.body as { posted?: { expenseMinor: number; revenueMinor: number } }).posted;
    if (posted === undefined) throw new Error(`GET /v1/assets/${truck.id}/finance?periodCode=${month} → ${read.status}, no posted totals`);
    return posted;
  };
  const exportMonth = async (month: string) => {
    const totals = await postedIn(month);
    await nav(`/assets/${truck.id}/money?period=${month}`);
    await quiet();
    // The full-page picture resizes the page, which closes an open menu: take it first.
    await shot(`export-${month}`, {
      caption: `VH001 · ${monthName(month)}: Export to Excel`,
      highlight: page.locator("[data-slot='list-actions']").filter({ visible: true }).first(),
    });
    const button = (await openListActions(page)).getByRole("menuitem", { name: t("Exporter vers Excel", "Export to Excel") });
    const got = await downloadExport(page, button, t("Préparation du fichier…", "Preparing the file…"), (suggested) =>
      path.join(dir, `${account.username}-${lang}-${suggested}`),
    );
    const expectedName = `transports-ngwa-vh001-${month}.xlsx`;
    if (got.suggested !== expectedName) wrong.push(`file name ${got.suggested}, expected ${expectedName}`);
    if (!got.sawPreparing) wrong.push(`no "Preparing the file…" state for ${got.suggested}`);
    const search = `assetId=${truck.id}&status=LEDGER&periodCode=${month}`;
    const rows = (await apiEntries(apiGet, search)).length;
    const books = (await apiEntries(apiGet, `${search}&view=books`)).length;
    const { report, command } = await checkXlsx(got.file, {
      lang,
      presets: ["TRUCKING"],
      entriesRows: rows,
      booksRows: books,
      expense: totals.expenseMinor,
      revenue: totals.revenueMinor,
    });
    log(`$ ${command}`);
    log(
      `${got.suggested}: ${report.entriesRows} entries rows (API ${rows}), ${report.booksRows} books rows (API ${books}); API posted ${totals.expenseMinor}/${totals.revenueMinor}; ` +
        `Check B11 ${report.check.B11?.value} B12 ${report.check.B12?.value} B13 ${report.check.B13?.value}; recomputed ${JSON.stringify(report.recomputed)}`,
    );
    for (const failure of report.failures) wrong.push(`${got.suggested}: ${failure}`);
    return report;
  };

  const later = await exportMonth(laterMonth);
  const cancellationWord = t(`Annulation de l'écriture ${repair.entryNumber}`, `Cancellation of entry ${repair.entryNumber}`);
  const cancellationRow = later.entries.find((row) => row.L === cancellationWord);
  log(`${laterMonth} file, cancellation row: ${JSON.stringify(cancellationRow ?? null)}`);
  if (cancellationRow === undefined) wrong.push(`the ${laterMonth} file has no row with Status "${cancellationWord}"`);
  else {
    if (cancellationRow.I !== -repair.amountMinor) wrong.push(`the cancellation row's Amount is ${String(cancellationRow.I)}, not −${repair.amountMinor}`);
    if (cancellationRow.K !== -repair.amountMinor) wrong.push(`the cancellation row's In totals is ${String(cancellationRow.K)}, not −${repair.amountMinor}`);
  }
  if (later.check.B11?.value !== e1) wrong.push(`the ${laterMonth} Check B11 is ${String(later.check.B11?.value)}, E1 is ${e1}`);
  const b15 = later.check.B15?.formula ?? "";
  if (!b15.startsWith("IF(AND(E11=")) wrong.push(`B15 holds "${b15}", not the overall match formula`);

  const earlier = await exportMonth(repairMonth);
  const cancelledWord = t(`Annulée en ${monthName(laterMonth)}`, `Cancelled in ${monthName(laterMonth)}`);
  const repairRow = earlier.entries.find((row) => row.B === repair.entryNumber);
  log(`${repairMonth} file, repair row: ${JSON.stringify(repairRow ?? null)}`);
  if (repairRow === undefined) wrong.push(`the ${repairMonth} file has no row for ${repair.entryNumber}`);
  else {
    if (repairRow.L !== cancelledWord) wrong.push(`the repair row's Status is "${String(repairRow.L)}", not "${cancelledWord}"`);
    if (repairRow.K !== repair.amountMinor) wrong.push(`the repair row's In totals is ${String(repairRow.K)}, not ${repair.amountMinor}`);
  }

  if (wrong.length > 0) throw new Error(`the cross-month export is wrong: ${wrong.join(" | ")}`);
};

export default flow;
