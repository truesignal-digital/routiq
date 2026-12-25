import type { Locator } from "playwright-core";
import { francs } from "../arrange.js";
import { openSidebar, type DriveScript } from "../browser.js";
import { apiEntries, listedEntryNumbers } from "../entries.js";
import { chooseRange, readResult, signedFrancs } from "../money.js";

const READS_COMPANY_MONEY = ["DIRECTOR", "ADMIN", "FINANCE"];

/** One line of text per row, spaces as plain spaces. */
const lines = async (rows: Locator) => (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
const lastAmount = (line: string) => {
  const amount = line.match(/((?:Loss|Perte) )?[−-]?\d{1,3}(?: \d{3})* FCFA$/)?.[0];
  if (amount === undefined) throw new Error(`no amount at the end of "${line}"`);
  return signedFrancs(amount);
};
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * Home answers five questions without a tab: the result, what to do, where the
 * money went, the trucks, and month by month (a computer only). Over 12 months
 * the result matches `GET /v1/finance/overview`, its categories add up to the
 * expenses, its trucks and company costs to the profit, and "See how we got
 * this" goes down to one entry with every level adding up to the one above.
 * The amount left out opens exactly the entries it sums. To do lists what
 * `GET /v1/todo?oneRowPerVehicle=true` returns, and Profit has a page where a
 * truck and a branch open the sum behind their result. A cashier and a driver
 * get their own work instead. Read-only.
 * Run: pnpm verify drive flow:dashboard --role director --lang en --reel
 *      (and --viewport 390x844; --role cashier or driver for their own work)
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, account, nav }) => {
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  await (await openSidebar(page)).getByRole("link", { name: t("Tableau de bord", "Dashboard"), exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await page.getByRole("heading", { level: 1, name: t("Tableau de bord", "Dashboard") }).waitFor();
  await quiet();

  if (!READS_COMPANY_MONEY.includes(account.role)) {
    const mine = page.locator("[data-slot='my-work']");
    await mine.waitFor();
    if ((await page.locator("[data-slot='money-result']").count()) !== 0) throw new Error(`${account.role} sees the company's result`);
    const missing = await apiEntries(apiGet, "recordedBy=ME&evidence=MISSING");
    const refused = await apiEntries(apiGet, "recordedBy=ME&refused=OPEN");
    const above = new Set([...missing, ...refused].map((entry) => entry.entryNumber));
    const others = (await apiEntries(apiGet, "recordedBy=ME")).filter((entry) => !above.has(entry.entryNumber));
    for (const [slot, all, most] of [
      ["my-missing-receipts", missing, 5],
      ["my-entries", others, 3],
    ] as const) {
      const shown = await lines(mine.locator(`[data-slot='${slot}'] li`));
      if (shown.length !== Math.min(all.length, most)) throw new Error(`${slot} shows ${shown.length} rows, the read has ${all.length}`);
      log(`${slot}: ${shown.length} of ${all.length}`);
    }
    await shot("my-work", { caption: `${account.role}: what they can start, then their own missing receipts and entries; no company result` });
    return;
  }

  // Finance's own page starts with what waits and leaves the trucks out.
  const finance = account.role === "FINANCE";
  await shot("this-month", { caption: "Home on this month: the result, what to do, where the money went and the trucks, with no tab to choose" });
  const leftOut = page.locator("[data-slot='money-left-out'] a[href*='status=SUBMITTED']");
  if ((await leftOut.count()) > 0) {
    const amount = francs((await leftOut.innerText()).match(/\d[\d\s]*/)?.[0] ?? "");
    await leftOut.click();
    await page.waitForURL((url) => url.pathname === "/finance/entries");
    await quiet();
    const search = new URL(page.url()).search;
    const waiting = await apiEntries(apiGet, search);
    const listed = await listedEntryNumbers(page, t);
    const total = sum(waiting.map((entry) => entry.amountMinor));
    if (total !== amount || listed.length !== waiting.length) {
      throw new Error(`left out ${amount}; its link ${search} lists ${listed.length} of ${waiting.length} entries making ${total}`);
    }
    log(`left out: ${amount} = ${waiting.map((entry) => entry.entryNumber).join(" + ")}`);
    await shot("left-out", { caption: `The amount not counted yet opens exactly the ${waiting.length} entries it sums` });
    await nav("/");
    await quiet();
  }

  type Window = { revenueMinor: number; expenseMinor: number; profitMinor: number | null };
  const read = await apiGet("/v1/finance/overview?range=TWELVE_MONTHS");
  const { period } = read.body as { period?: Window };
  if (read.status !== 200 || period === undefined) throw new Error(`GET /v1/finance/overview → ${read.status}`);
  await chooseRange(page, t, "12-months");
  await quiet();
  const mode = await page.locator("[data-slot='dashboard-home']").getAttribute("data-mode");
  if (mode !== "profit") {
    const amount = page.locator("[data-slot='money-result-amount']");
    const shown = (await amount.count()) === 0 ? 0 : francs(await amount.innerText());
    if (shown !== period.expenseMinor) throw new Error(`the costs view shows ${shown}, the read says ${period.expenseMinor}`);
    await shot("costs", { caption: "No revenue counted here: the page shows expenses, or that nothing is counted, and no profit" });
    return;
  }
  const result = await readResult(page, t);
  const read12 = { resultMinor: period.profitMinor, revenueMinor: period.revenueMinor, expenseMinor: period.expenseMinor };
  if (JSON.stringify(result) !== JSON.stringify(read12)) throw new Error(`the result shows ${JSON.stringify(result)}, the read says ${JSON.stringify(read12)}`);
  log(`result over 12 months: ${result.revenueMinor} − ${result.expenseMinor} = ${result.resultMinor}`);
  await shot("12-months", { caption: "Last 12 full months: profit, and the revenue and expenses that make it", highlight: page.locator("[data-slot='money-result']") });

  const categories = await lines(page.locator("[data-slot='money-categories'] li"));
  if (sum(categories.map(lastAmount)) !== result.expenseMinor) throw new Error(`categories ${categories.join(" | ")} do not make ${result.expenseMinor}`);
  log(`categories add up to ${result.expenseMinor}: ${categories.join(" | ")}`);
  if (!finance) {
    const card = page.locator("[data-slot='money-vehicles']");
    const trucks = await lines(card.locator("li"));
    // Company costs take their amount off without a minus. Parts from the store are
    // on the trucks and in the store's purchases, so with some the card says how
    // much and drops the total row.
    const costs = new RegExp(`^${t("Frais généraux", "Company costs")}`);
    const worth = (line: string) => (costs.test(line) ? -lastAmount(line) : lastAmount(line));
    const fromStore = (await card.innerText()).replace(/\s+/g, " ").match(/(\d{1,3}(?: \d{3})* FCFA) (?:de pièces du magasin|of parts from the store)/)?.[1];
    const made = fromStore === undefined ? sum(trucks.slice(0, -1).map(worth)) : sum(trucks.map(worth)) + francs(fromStore);
    if (made !== result.resultMinor || (fromStore === undefined && lastAmount(trucks.at(-1) ?? "") !== result.resultMinor)) {
      throw new Error(`trucks ${trucks.join(" | ")}${fromStore === undefined ? "" : ` and ${fromStore} from the store`} do not make ${result.resultMinor}`);
    }
    log(`trucks and company costs add up to the result: ${trucks.join(" | ")}`);
    await shot("trucks", { caption: "Trucks: losses first, then the best, company costs, and a total equal to the result", highlight: card });
    if ((await page.locator("[data-slot='money-months']").isVisible()) === phone) throw new Error(`month by month is ${phone ? "shown on a phone" : "missing on a computer"}`);
  }

  await page.locator("[data-slot='money-result']").getByRole("button", { name: t("Voir le calcul", "See how we got this") }).click();
  const trace = page.getByRole("dialog");
  // Under a profit, a row named expenses or company costs takes its amount off without a minus.
  const takesOff = new RegExp(`^${t("(Dépenses|Frais généraux)", "(Expenses|Company costs)")}`);
  let above: number | undefined = Math.abs(result.resultMinor);
  for (let level = 1; level <= 6; level += 1) {
    const total = trace.locator("[data-slot='trace-sum']");
    const entry = trace.getByRole("link", { name: t("Ouvrir l’écriture", "Open the entry") });
    await total.or(entry).first().waitFor();
    await quiet();
    if ((await entry.count()) > 0) {
      await shot("trace-entry", { caption: "The last level is the entry itself: what for, who was paid, who recorded and approved it", highlight: trace });
      break;
    }
    const parts = await lines(trace.locator("[data-slot='trace-row']"));
    const amounts = parts.map((part) => (level === 1 && takesOff.test(part) ? -lastAmount(part) : lastAmount(part)));
    const said = Math.abs(lastAmount((await total.innerText()).replace(/\s+/g, " ")));
    if (Math.abs(sum(amounts)) !== said || (above !== undefined && said !== above)) {
      throw new Error(`trace level ${level}: ${parts.join(" | ")} says ${said}, the level above said ${above}`);
    }
    log(`trace level ${level}: ${amounts.join(" + ")} = ${said}`);
    await shot(`trace-${level}`, { caption: `Level ${level}: its lines add up to ${said} FCFA, the figure pressed above`, highlight: trace });
    above = Math.abs(amounts.at(-1) ?? 0);
    await trace.locator("[data-slot='trace-row']").last().click();
    if (level === 6) throw new Error("six levels down and no entry");
  }
  await page.keyboard.press("Escape");
  await trace.waitFor({ state: "hidden" });

  const todo = (await apiGet("/v1/todo?oneRowPerVehicle=true")).body as { totalCount: number; rows: unknown[] };
  const limit = phone ? 3 : 5;
  const onHome = await page.locator("[data-slot='money-todo'] [data-slot='to-do-row']").count();
  if (onHome !== Math.min(limit, todo.rows.length)) throw new Error(`Home lists ${onHome} things to do, expected ${Math.min(limit, todo.rows.length)}`);
  await nav("/to-do");
  await page.locator("[data-slot='to-do-row']").first().waitFor();
  await quiet();
  const listed = await page.locator("[data-slot='money-todo'] [data-slot='to-do-row']").count();
  if (listed !== todo.rows.length) throw new Error(`To do lists ${listed} rows, the read has ${todo.rows.length}`);
  await shot("to-do", { caption: `To do: all ${listed} rows, safety first` });

  /** The first row's figure opens a sum of the same amount. */
  const openFirstSum = async (table: Locator, name: string, caption: string) => {
    const row = table.locator("tbody tr, [data-slot='data-table-row']").filter({ visible: true }).first();
    const said = Math.abs(lastAmount((await row.innerText()).replace(/\s+/g, " ").trim()));
    await row.getByRole("button").first().click();
    const total = trace.locator("[data-slot='trace-sum']");
    await total.waitFor();
    await quiet();
    const summed = Math.abs(lastAmount((await total.innerText()).replace(/\s+/g, " ").trim()));
    if (summed !== said) throw new Error(`${name}: the row says ${said}, its sum says ${summed}`);
    log(`${name}: the row's ${said} opens a sum of ${summed}`);
    await shot(name, { caption, highlight: trace });
    await page.keyboard.press("Escape");
    await trace.waitFor({ state: "hidden" });
  };
  await nav("/profit-by-vehicle?range=12-months");
  await page.locator("[data-slot='company-lines']").waitFor();
  await quiet();
  await shot("profit-by-truck", { caption: "Profit by truck, down to the company's profit" });
  await openFirstSum(page.getByRole("main"), "truck-sum", "A truck opens the sum behind its result");
  await nav("/profit-by-branch?range=12-months");
  await page.locator("[data-slot='dashboard-branches']").waitFor();
  await quiet();
  await shot("profit-by-branch", { caption: "Profit by branch, on the same page's second tab" });
  await openFirstSum(page.locator("[data-slot='dashboard-branches']"), "branch-sum", "A branch opens the sum behind its result, truck by truck");
};

export default flow;
