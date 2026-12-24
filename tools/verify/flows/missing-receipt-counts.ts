import { randomUUID } from "node:crypto";
import { mustCommand } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers } from "../entries.js";

const count = (text: string | null) => Number((text ?? "").match(/\d+/)?.[0] ?? Number.NaN);

/**
 * #741: each missing-receipt number equals the rows its link opens. Arranges
 * three posted fuel expenses with no receipt, a 120 000 one left waiting for
 * approval, a 150 000 one that Direction rejects, and cancels one of the three
 * from its panel; then, for the Money tile, the Entries chip, the Dashboard
 * sentence and the To-do row, reads the number, follows its link and counts the
 * listed rows on every page. The posted and the waiting ones must be listed;
 * the rejected one, the cancelled one and its reversal must not.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:missing-receipt-counts --role finance --lang en
 */
const flow: DriveScript = async ({ page, state, t, nav, shot, quiet, log, apiGet }) => {
  const tag = `Proof-741m-${Date.now().toString(36)}`;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" });
  const record = async (role: string, amountMinor: number, suffix: string) => {
    const entryId = randomUUID();
    await mustCommand(state, role, "record-expense", {
      entryId,
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate: today,
      counterpartyName: `${tag}-${suffix}`,
      amountMinor,
      currency: "XAF",
      paymentMethod: "CASH",
      postings: [{ amountMinor }],
    });
    const read = await apiGet(`/v1/finance/entries/${entryId}`);
    return { id: entryId, ...(read.body as { entryNumber: string; status: string; rowVersion: number }) };
  };
  const kept = [await record("finance", 30_000, "a"), await record("finance", 40_000, "b")];
  const toCancel = await record("finance", 45_000, "c");
  const toReject = await record("finance", 150_000, "d");
  const waiting = await record("finance", 120_000, "e");
  log(`arranged: ${[...kept, toCancel, toReject, waiting].map((e) => `${e.entryNumber} ${e.status}`).join(", ")}`);
  if (kept.some((e) => e.status !== "POSTED")) throw new Error(`${kept.map((e) => `${e.entryNumber} ${e.status}`).join(", ")}, expected POSTED`);
  if (waiting.status !== "SUBMITTED") throw new Error(`${waiting.entryNumber} is ${waiting.status}, expected SUBMITTED`);
  if (toReject.status !== "SUBMITTED") throw new Error(`${toReject.entryNumber} is ${toReject.status}, expected SUBMITTED`);
  await mustCommand(state, "director", "reject-entry", { entryId: toReject.id, reason: "Proof 741: not ours" }, toReject.rowVersion);

  await nav(`/finance/entries`);
  await page.getByRole("button", { name: toCancel.entryNumber, exact: true }).click();
  const panel = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: toCancel.entryNumber }) });
  const cancel = t("Annuler l'écriture", "Cancel entry");
  await panel.getByRole("button", { name: cancel, exact: true }).click();
  const form = page.getByRole("dialog", { name: cancel });
  await form.getByRole("radio", { name: t("Saisie en double", "Entered twice") }).click();
  await form.getByRole("button", { name: cancel, exact: true }).click();
  await form.waitFor({ state: "hidden", timeout: 15_000 });
  const cancelled = (await apiGet(`/v1/finance/entries/${toCancel.id}`)).body as { status: string; reversedByEntryId: string | null };
  if (cancelled.status !== "REVERSED" || cancelled.reversedByEntryId === null) throw new Error(`${toCancel.entryNumber} is ${cancelled.status} after Cancel entry`);
  const reversal = ((await apiGet(`/v1/finance/entries/${cancelled.reversedByEntryId}`)).body as { entryNumber: string }).entryNumber;
  const absent = [toReject.entryNumber, toCancel.entryNumber, reversal];
  log(`cancelled ${toCancel.entryNumber} (reversal ${reversal}); rejected ${toReject.entryNumber}`);
  // The "Entry cancelled" toast would cover the numbers in every shot below.
  const toasts = page.locator("[data-slot='toast']");
  for (const close of await page.locator("[data-slot='toast'] [data-slot='toast-close']").all()) await close.click().catch(() => undefined);
  await toasts.first().waitFor({ state: "detached", timeout: 15_000 });
  await quiet();

  const wrong: string[] = [];
  const results: string[] = [];
  const check = async (source: string, shown: number) => {
    const search = new URL(page.url()).search;
    const rows = await listedEntryNumbers(page, t);
    const api = await apiEntries(apiGet, search);
    results.push(`${source}: shows ${shown}, list ${search} has ${rows.length} rows, API ${api.length}`);
    if (rows.length !== shown) wrong.push(`${source} shows ${shown} but its list (${search}) has ${rows.length} rows: ${rows.join(", ")}`);
    if (api.length !== shown) wrong.push(`${source} shows ${shown} but GET /v1/finance/entries${search} has ${api.length}`);
    for (const number of absent) {
      if (rows.includes(number)) wrong.push(`${source}'s list shows ${number}, which is rejected or cancelled`);
      if (api.some((e) => e.entryNumber === number)) wrong.push(`${source}'s API list holds ${number}`);
    }
    for (const e of [...kept, waiting]) {
      const what = `${e.entryNumber}, a ${e.status === "SUBMITTED" ? "waiting" : "counted"} expense with no receipt`;
      if (!rows.includes(e.entryNumber)) wrong.push(`${source}'s list lacks ${what}`);
      if (!api.some((a) => a.entryNumber === e.entryNumber)) wrong.push(`${source}'s API list lacks ${what}`);
    }
    return rows.length;
  };

  // 1. Money › Overview tile, this month.
  await nav("/finance");
  const tile = page.locator("[data-metric='missing']").first();
  await tile.waitFor();
  await quiet();
  const tileCount = count(await tile.locator("[data-slot='metric-value']").textContent());
  await shot("money-tile", { caption: `Money tile: ${tileCount} = this month's expenses with no receipt, posted or waiting for approval`, highlight: tile });
  await tile.locator("a").first().click();
  await page.waitForURL((url) => url.pathname === "/finance/entries");
  await quiet();
  const monthRows = await check("Money Overview tile", tileCount);
  await shot("money-tile-list", { caption: `The tile's link opens Entries for this month with no receipt: ${monthRows} rows` });

  // 2. Entries chip, this month.
  await nav("/finance/entries");
  const chip = page.locator("[data-slot='money-missing-filter']").first();
  await chip.waitFor();
  await quiet();
  const chipCount = count(await chip.textContent());
  await chip.click();
  await page.waitForURL((url) => url.search.includes("evidence=MISSING"));
  await quiet();
  const chipRows = await check("Entries chip", chipCount);
  await shot("entries-chip", { caption: `Entries chip: ${chipCount} entries this month with no receipt; pressed, the list shows ${chipRows} rows`, highlight: chip });

  // 3. Dashboard sentence, this month. It carries no link of its own: its rows are the month's list above.
  await nav("/");
  const sentence = page.locator("[data-slot='dashboard-missing-receipt']").first();
  await sentence.waitFor();
  await quiet();
  const sentenceCount = count(await sentence.textContent());
  await shot("dashboard-sentence", { caption: `Dashboard: ${sentenceCount} entries this month have no receipt, the same count as the Money tile`, highlight: sentence });
  results.push(`Dashboard sentence: shows ${sentenceCount}, no link; this month's list has ${monthRows} rows`);
  if (sentenceCount !== monthRows) wrong.push(`the Dashboard sentence says ${sentenceCount}, this month's missing-receipt list has ${monthRows}`);

  // 4. To-do row, everything still due.
  await nav("/to-do");
  const todo = page.locator("[data-slot='to-do-row']").filter({ hasText: t("justificatif", "no receipt") }).first();
  await todo.waitFor();
  await quiet();
  const todoCount = count(await todo.locator("p").first().textContent());
  await shot("todo-row", { caption: `To do: ${todoCount} entries have no receipt in every month, not only this one`, highlight: todo });
  await todo.getByRole("link").click();
  await page.waitForURL((url) => url.pathname === "/finance/entries");
  await quiet();
  const todoRows = await check("To-do row", todoCount);
  await shot("todo-list", { caption: `The To do link opens every entry with no receipt, any month: ${todoRows} rows` });

  for (const line of results) log(line);
  if (wrong.length > 0) throw new Error(`missing-receipt counts disagree: ${wrong.join(" | ")}`);
};

export default flow;
