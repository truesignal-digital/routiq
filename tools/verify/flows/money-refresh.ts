import { francs } from "../arrange.js";
import type { DriveScript } from "../browser.js";

/**
 * #741: recording an expense refreshes Money › Entries, the Overview tiles and
 * Home without a page reload. Finance records a 50 000 FCFA loading expense
 * (under the 100 000 threshold, so it posts at once); the new row must appear,
 * no `load` event may fire, and both expense tiles must rise by exactly 50 000.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:money-refresh --role finance --lang en
 */
const fcfa = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} FCFA`;

const flow: DriveScript = async ({ page, t, nav, shot, quiet, log, apiGet }) => {
  const amount = 50_000;
  const counterparty = `Proof-741-${Date.now().toString(36)}`;
  const expenseTile = page.locator("[data-metric='expenses'] [data-slot='metric-value']").first();
  const readTile = async () => {
    await expenseTile.waitFor();
    await quiet();
    const shown = (await expenseTile.textContent())?.trim() ?? "";
    // Before the period's first posted entry the tile names no amount.
    return shown === t("Non renseigné", "Not recorded") ? 0 : francs(shown);
  };
  let loads = 0;
  page.on("load", () => {
    loads += 1;
  });
  const wrong: string[] = [];

  await nav("/finance");
  const overviewBefore = await readTile();
  await shot("overview-before", { caption: `Before: the Money Overview expense tile shows ${fcfa(overviewBefore)}`, highlight: expenseTile });
  await nav("/");
  const homeBefore = await readTile();
  await shot("home-before", { caption: `Before: Home's expense tile shows ${fcfa(homeBefore)}`, highlight: expenseTile });
  const summaryBefore = (await apiGet("/v1/finance/summary")).body as { outMinor: number };
  log(`before: Overview expenses ${overviewBefore}, Home expenses ${homeBefore}, API outMinor ${summaryBefore.outMinor}`);

  await nav("/finance/entries");
  const loadsAtEntries = loads;
  await nav("/finance/record");
  const form = page.getByRole("dialog", { name: t("Saisir une écriture", "Record an entry") });
  await form.waitFor();
  // Finance spans every branch, so the form asks which one pays.
  const branch = page.getByRole("combobox", { name: t("Agence", "Branch") });
  if ((await branch.count()) > 0) {
    await branch.click();
    await page.getByRole("option", { name: /Douala|DLA/ }).first().click();
  }
  await page.getByRole("combobox", { name: t("Catégorie", "Category") }).click();
  await page.getByRole("option", { name: t("Chargement", "Loading") }).click();
  await page.getByLabel(t("Montant (FCFA)", "Amount (FCFA)")).fill(String(amount));
  await page.getByLabel(t("Tiers (optionnel)", "Counterparty (optional)")).fill(counterparty);
  await shot("record-form", { caption: `Finance records a 50 000 FCFA loading expense for ${counterparty}`, highlight: form });
  await page.getByRole("button", { name: t("Enregistrer la dépense", "Record the expense") }).click();
  await page.waitForURL((url) => url.pathname === "/finance/entries");

  const row = page.getByRole("row").or(page.locator("div.rounded-xl.border")).filter({ hasText: counterparty }).last();
  const seen = await row.waitFor({ timeout: 10_000 }).then(
    () => true,
    () => false,
  );
  await quiet();
  await shot("entries-after-record", { caption: `${counterparty} is in Entries without a reload`, ...(seen ? { highlight: row } : {}) });
  if (!seen) wrong.push(`Entries does not list ${counterparty} after recording (no reload)`);
  if (loads !== loadsAtEntries) wrong.push(`the page reloaded: ${loads - loadsAtEntries} load event(s) after opening Entries`);

  const listed = (await apiGet(`/v1/finance/entries?status=LEDGER`)).body as { entries: Array<{ entryNumber: string; status: string; counterpartyName: string | null; amountMinor: number }> };
  const entry = listed.entries.find((e) => e.counterpartyName === counterparty);
  if (entry === undefined || entry.status !== "POSTED") wrong.push(`the API has ${counterparty} as ${entry?.status ?? "missing"}, expected POSTED`);
  else log(`api: ${entry.entryNumber} POSTED ${entry.amountMinor} XAF`);

  await nav("/finance");
  const overviewAfter = await readTile();
  await shot("overview-after-record", { caption: `After: the Money Overview expense tile rose by 50 000 FCFA, from ${fcfa(overviewBefore)} to ${fcfa(overviewAfter)}`, highlight: expenseTile });
  if (overviewAfter - overviewBefore !== amount) wrong.push(`Overview expenses ${overviewBefore} → ${overviewAfter}, expected +${amount}`);

  await nav("/");
  const homeAfter = await readTile();
  await shot("home-after-record", { caption: `After: Home's expense tile rose by 50 000 FCFA, from ${fcfa(homeBefore)} to ${fcfa(homeAfter)}`, highlight: expenseTile });
  if (homeAfter - homeBefore !== amount) wrong.push(`Home expenses ${homeBefore} → ${homeAfter}, expected +${amount}`);

  const summaryAfter = (await apiGet("/v1/finance/summary")).body as { outMinor: number };
  if (summaryAfter.outMinor !== overviewAfter) wrong.push(`Overview shows ${overviewAfter}, API outMinor ${summaryAfter.outMinor}`);
  if (loads !== loadsAtEntries) wrong.push(`the page reloaded: ${loads - loadsAtEntries} load event(s) in total`);
  log(`after: Overview ${overviewAfter}, Home ${homeAfter}, API outMinor ${summaryAfter.outMinor}, load events since Entries ${loads - loadsAtEntries}`);
  if (wrong.length > 0) throw new Error(`money refresh is wrong:\n- ${wrong.join("\n- ")}`);
};

export default flow;
