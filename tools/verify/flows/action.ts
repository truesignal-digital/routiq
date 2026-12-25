import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { chooseRange, fillExpense } from "../money.js";
import { fillProblem } from "../report-problem.js";
import { waitForRecordPage } from "../list-row.js";

type T = (fr: string, en: string) => string;

async function signInAs(page: Page, role: string): Promise<void> {
  const account = resolveAccount(role);
  await signOutThroughNameMenu(page);
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(account.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

/** The form says who acts next, by name and role; returns the whole sentence. */
async function whoActsNext(page: Page, t: T): Promise<string> {
  const next = page.getByRole("dialog").filter({ hasText: t("La suite", "What happens next") }).last();
  await next.waitFor();
  const said = (await next.innerText()).replace(/\s+/g, " ").trim();
  if (!/\p{Lu}[\p{L}'’-]+(?: \p{Lu}\.)? \([^)]+\)/u.test(said)) throw new Error(`after sending, no name and role in "${said}"`);
  return said;
}

/**
 * One request from the person who sees it to the person who decides, without
 * knowing the app (#872): a driver presses "My truck has a problem", a cashier
 * "We paid for something", and each form answers with who acts next, by name
 * and role. Finance finds the expense under To do and approves it, and the
 * Director opens the profit down to an entry that names who recorded it.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:action --role driver --lang en --viewport 390x844 --reel
 */
const flow: DriveScript = async ({ page, t, nav, shot, quiet, log, apiGet }) => {
  const close = () => page.getByRole("dialog").getByRole("button", { name: t("Fermer", "Close"), exact: true }).last().click();
  const list = page.locator("[data-slot='action-list']");
  const what = `Brakes are weak ${Date.now().toString(36).slice(-4)}`;

  await nav("/");
  await list.waitFor();
  await quiet();
  await shot("driver-home", { caption: "The driver's first page asks one question: what do you want to do?", highlight: list });
  await list.getByRole("button", { name: t("Mon camion a un problème", "My truck has a problem") }).click();
  const problem = page.getByRole("dialog", { name: t("Mon camion a un problème", "My truck has a problem") });
  await problem.waitFor();
  const truck = problem.getByRole("combobox", { name: t("Camion", "Truck") });
  await truck.waitFor();
  await quiet();
  if (!/VH\d/.test(await truck.innerText())) {
    await truck.click();
    await page.getByRole("option").first().click();
  }
  await fillProblem({ t }, problem, { what, canDrive: true });
  await quiet();
  await shot("driver-problem", { caption: "Three answers: which truck, what is wrong, and can it drive safely", highlight: problem });
  await problem.getByRole("button", { name: t("Signaler le problème", "Report the problem") }).click();
  const repairNext = await whoActsNext(page, t);
  log(`driver, after sending: ${repairNext}`);
  await quiet();
  await shot("driver-next", { caption: "The app names the person who acts next, and that person's role" });
  await close();

  await signInAs(page, "cashier");
  await list.waitFor();
  await quiet();
  await list.getByRole("button", { name: t("Nous avons payé quelque chose", "We paid for something") }).click();
  const paid = `Cargo cover ${Date.now().toString(36).slice(-4)}`;
  const expense = await fillExpense(page, t, { category: ["Assurance", "Insurance"], amount: 150_000, description: paid });
  await shot("cashier-expense", { caption: "The cashier starts from the same question and records 150 000 FCFA", highlight: expense });
  await page.getByRole("button", { name: t("Enregistrer la dépense", "Record the expense") }).click();
  const approvalNext = await whoActsNext(page, t);
  log(`cashier, after sending: ${approvalNext}`);
  await quiet();
  await shot("cashier-next", { caption: "Above 100 000 FCFA somebody has to approve: the app says who, and that the receipt is missing" });
  await close();

  const submitted = await apiGet("/v1/finance/entries?status=SUBMITTED");
  const entry = ((submitted.body as { entries?: Array<{ id: string; entryNumber: string; description?: string | null }> }).entries ?? []).find(
    (item) => item.description === paid,
  );
  if (entry === undefined) throw new Error(`no entry to approve for ${paid}`);

  await signInAs(page, "finance");
  const todo = page.locator("[data-slot='money-todo']");
  await todo.waitFor();
  await quiet();
  await shot("finance-todo", { caption: "Finance opens the app on what waits for them", highlight: todo });
  await nav(`/finance/entries/${entry.id}`);
  await waitForRecordPage(page, entry.entryNumber);
  await quiet();
  await page.getByRole("button", { name: t("Approuver l'écriture", "Approve entry"), exact: true }).last().click();
  await page.getByText(t("Écriture approuvée", "Entry approved")).first().waitFor();
  const status = ((await apiGet(`/v1/finance/entries/${entry.id}`)).body as { status?: string }).status;
  if (status !== "POSTED") throw new Error(`${entry.entryNumber} is ${status} after approval`);
  log(`${entry.entryNumber} approved by Finance`);
  await quiet();
  await shot("finance-approved", { caption: "One button approves it, and the page names who recorded and who approved" });

  await signInAs(page, "director");
  await page.locator("[data-slot='money-result']").waitFor();
  await quiet();
  await chooseRange(page, t, "12-months");
  await quiet();
  await shot("director-result", { caption: "The Director sees one sentence: revenue, less expenses, is the profit", highlight: page.locator("[data-slot='money-result']") });
  await page.locator("[data-slot='money-result']").getByRole("button", { name: t("Voir le calcul", "See how we got this") }).click();
  const trace = page.getByRole("dialog");
  const open = trace.getByRole("link", { name: t("Ouvrir l’écriture", "Open the entry") });
  for (let level = 1; level <= 6; level += 1) {
    await trace.locator("[data-slot='trace-sum']").or(open).first().waitFor();
    await quiet();
    if ((await open.count()) > 0) break;
    await shot(`trace-${level}`, { caption: level === 1 ? "See how we got this: the parts that make the profit" : "Each line opens the lines that make it", highlight: trace });
    await trace.locator("[data-slot='trace-row']").last().click();
  }
  const source = (await trace.innerText()).replace(/\s+/g, " ");
  if (!source.includes(t("Saisie par", "Recorded by"))) throw new Error(`the last level does not name who recorded it: ${source}`);
  await shot("trace-entry", { caption: "The last level is the entry itself: who recorded it, who approved it, and the receipt", highlight: trace });
};

export default flow;
