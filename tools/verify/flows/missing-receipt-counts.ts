import { randomUUID } from "node:crypto";
import { mustCommand } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers } from "../entries.js";

const count = (text: string | null) => Number((text ?? "").match(/\d+/)?.[0] ?? Number.NaN);

/**
 * #741: each missing-receipt number equals the rows its link opens. Arranges
 * three posted fuel expenses with no receipt, a 120 000 one left waiting for
 * approval, a 150 000 one that Direction rejects, and cancels one of the three
 * from its panel; then reads the number on the To-do row and on the Dashboard's,
 * follows the link and counts the listed rows on every page. The Entries filter
 * shows no number: pressing it must list the same entries. The posted and the waiting ones must be listed;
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

  // 1. The Entries filter, every month.
  await nav("/finance/entries");
  // On a phone the filters fold into one button (#300).
  if ((page.viewportSize()?.width ?? 1440) < 768) await page.getByRole("button", { name: new RegExp(`^${t("Filtres", "Filters")}`) }).first().click();
  const chip = page.locator("[data-slot='money-missing-filter']").filter({ visible: true }).first();
  await chip.click();
  await page.waitForURL((url) => url.search.includes("evidence=MISSING"));
  if (/\d/.test(await chip.innerText())) throw new Error("the Missing receipt filter repeats the number To do gives");
  await quiet();
  await shot("entries-filter", { caption: "Entries: the Missing receipt filter is on; the number itself is said once, in To do", highlight: chip });
  await page.keyboard.press("Escape");
  await quiet();
  const missing = (await apiEntries(apiGet, "evidence=MISSING")).length;
  const chipRows = await check("Entries filter", missing);
  await shot("entries-list", { caption: `The list holds the ${chipRows} entries with no receipt, posted or waiting for approval` });

  // 2 and 3. The To-do row, on its page and on the page a role opens first.
  for (const [where, path] of [
    ["To do", "/to-do"],
    ["Home", "/"],
  ] as const) {
    await nav(path);
    await page.locator("[data-slot='to-do-row']").first().waitFor();
    await quiet();
    const todo = page.locator("[data-slot='to-do-row']").filter({ hasText: t("reçu", "no receipt") }).first();
    if (path === "/" && (await todo.count()) === 0) {
      results.push("Home: safer or older things fill its To do; the row is on the To do page");
      continue;
    }
    await todo.waitFor();
    const said = count(await todo.locator("p").first().textContent());
    await shot(`${where.toLowerCase().replace(" ", "-")}-row`, { caption: `${where}: ${said} entries have no receipt, in every month`, highlight: todo });
    await todo.getByRole("link").click();
    await page.waitForURL((url) => url.pathname === "/finance/entries");
    await quiet();
    const rows = await check(`${where} row`, said);
    await shot(`${where.toLowerCase().replace(" ", "-")}-list`, { caption: `Its link opens the ${rows} entries it counts` });
  }

  for (const line of results) log(line);
  if (wrong.length > 0) throw new Error(`missing-receipt counts disagree: ${wrong.join(" | ")}`);
};

export default flow;
