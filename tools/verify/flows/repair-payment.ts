import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { leaveConfirmation } from "../report-problem.js";
import { ONE_PIXEL } from "../sign-in.js";

interface WorkOrderRead {
  id: string;
  status: string;
  actualCostMinor: number | null;
}

const spaced = (text: string) => text.replace(/\s/g, " ");
const money = (amount: string) => new RegExp(`${amount.replace(" ", "\\s")}\\sFCFA`);

/**
 * Who paid for a repair (#891): the technician closes TR001's open repair with
 * their own 35 000 FCFA and sees they are owed; the cash desk gives it back from
 * its first page; Finance pays 10 000 of the 15 000 left to the garage. The
 * repair's cost is the same before and after.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:repair-payment --role technician --lang fr --viewport 360x740
 */
const flow: DriveScript = async ({ page, t, nav, shot, quiet, log, apiGet }) => {
  const read = async <T>(route: string): Promise<T> => {
    const response = await apiGet(route);
    if (response.status !== 200) throw new Error(`GET ${route} → ${response.status}`);
    return response.body as T;
  };
  const { items: assets } = await read<{ items: Array<{ id: string; assetCode: string }> }>("/v1/assets?search=TR001");
  const asset = assets.find((a) => a.assetCode === "TR001");
  if (asset === undefined) throw new Error("no TR001 (reseed?)");
  const { items: orders } = await read<{ items: WorkOrderRead[] }>(`/v1/work-orders?assetId=${asset.id}`);
  const order = orders.find((o) => o.status === "APPROVED");
  if (order === undefined) throw new Error("no approved repair on TR001 (reseed?)");
  const cost = async () => (await read<WorkOrderRead>(`/v1/work-orders/${order.id}`)).actualCostMinor;
  const panelRoute = `/assets/${asset.id}?panel=work_order:${order.id}`;
  const settled = async (label: string, caption: string) => {
    await quiet();
    await page.waitForTimeout(400);
    await shot(label, { caption });
  };

  await nav(panelRoute);
  await page.getByRole("dialog").last().getByRole("button", { name: t("Terminer la réparation", "Finish the repair"), exact: true }).click();
  const close = page.getByRole("dialog").last();
  await close.getByLabel(t("Ce qui a été fait", "What was done")).fill(t("Pneus et feux remplacés", "Tires and lights replaced"));
  await close
    .getByRole("group", { name: t("Le problème est-il réglé ?", "Is the problem fixed?") })
    .getByText(t("Oui", "Yes"), { exact: true })
    .click({ timeout: 1500 })
    .catch(() => log("no problem to answer for on this repair"));
  // The seeded repair already has costs, so this one is added to them.
  const add = close.getByRole("button", { name: t("Oui, ajouter un coût", "Yes, add a cost"), exact: true });
  if (await add.isVisible()) await add.click();
  await close
    .getByLabel(t("Combien a coûté la réparation ?", "How much did the repair cost?"))
    .or(close.getByLabel(t("Montant à ajouter", "Amount to add")))
    .first()
    .fill("35000");
  await close.locator("input[type=file]").first().setInputFiles({ name: "recu.png", mimeType: "image/png", buffer: ONE_PIXEL });
  const question = close.getByRole("group", { name: t("Qui a payé ?", "Who paid?") });
  await question.scrollIntoViewIfNeeded();
  await settled("who-paid-question", "One question, four answers");
  await question.getByText(t("La caisse", "The cash desk"), { exact: true }).click();
  const given = close.getByLabel(t("Combien la caisse vous a remis ?", "How much cash were you given?"));
  await given.fill("40000");
  await given.press("Tab");
  await close.getByText(money("5 000")).last().scrollIntoViewIfNeeded();
  await settled("who-paid-cash-desk", "Given 40 000 for a repair of 35 000: 5 000 to give back");
  await question.getByText(t("Pas encore payé", "Not paid yet"), { exact: true }).click();
  await settled("who-paid-not-paid", "The garage waits: its name can stay empty");
  await question.getByText(t("Moi", "Me"), { exact: true }).click();
  await settled("who-paid-me", "Paid from their own pocket: 35 000 owed to them");
  await close.getByRole("button", { name: t("Terminer la réparation", "Finish the repair"), exact: true }).click();
  await leaveConfirmation({ page, t }, new RegExp(`^${t("Réparation terminée", "Repair finished")}`));
  await settled("technician-told", "Finished, and what the cash desk now owes them");
  await quiet();
  const costBefore = await cost();

  await nav(panelRoute);
  const owes = page.getByText(new RegExp(t("La caisse vous doit", "The cash desk owes you"))).first();
  await owes.waitFor();
  await owes.scrollIntoViewIfNeeded();
  await settled("technician-is-owed", "The repair says what the cash desk owes them");
  await page.getByRole("dialog").last().getByText(t("Reçu joint", "Receipt attached")).scrollIntoViewIfNeeded();
  await settled("technician-receipt", "Their receipt stays with the cost of the repair");

  await nav("/maintenance");
  await signInAs(page, "cashier");
  await page.locator("[data-slot='money-todo']").waitFor();
  await settled("cash-desk-home", "The cash desk's first page opens on the money people wait for");
  const give = page.getByRole("listitem").filter({ hasText: money("35 000") });
  const waiting = await give.count();
  await give.last().getByRole("button", { name: t("Remettre", "Give") }).or(give.last().getByRole("link", { name: t("Remettre", "Give") })).first().click();
  const pay = page.getByRole("dialog").last();
  await pay.getByRole("button", { name: t("Argent remis", "Cash given") }).waitFor();
  await settled("cash-desk-dialog", "One tap: the amount, the day and the method are filled in");
  await pay.getByRole("button", { name: t("Argent remis", "Cash given") }).click();
  await pay.waitFor({ state: "detached" });
  await settled("cash-desk-given", "Given: the line leaves the list");
  await nav("/");
  await quiet();
  const left = await give.count();
  if (left !== waiting - 1) throw new Error(`the cash desk still has ${left} line(s) of 35 000, had ${waiting}`);
  log(`cash desk: ${waiting} line(s) of 35 000 before, ${left} after`);

  await signInAs(page, "finance");
  await nav("/finance/owed");
  await page.getByText("Garage Akwa").first().waitFor();
  await settled("finance-list", "What is left to settle, oldest first");
  await page.locator("tr, li, [data-slot='data-table-row']").filter({ hasText: "Garage Akwa" }).first().getByRole("button").last().click();
  await page.getByRole("menuitem", { name: t("Payer", "Pay") }).click();
  const garage = page.getByRole("dialog").last();
  const amount = garage.getByLabel(t("Montant", "Amount"), { exact: true });
  await amount.fill("10000");
  await amount.press("Tab");
  await settled("finance-dialog", "Finance pays part of what the garage is owed");
  await garage.getByRole("combobox", { name: t("Moyen de paiement", "Payment method") }).click();
  await page.getByRole("option", { name: "Mobile Money" }).or(page.getByRole("option", { name: "MTN MoMo" })).first().click();
  await garage.getByRole("button", { name: t("Payé", "Paid"), exact: true }).click();
  await garage.waitFor({ state: "detached" });
  await settled("finance-part-paid", "5 000 stays on the list");
  const row = page.locator("tr, li, [data-slot='data-table-row']").filter({ hasText: "Garage Akwa" }).first();
  if (!money("5 000").test(await row.innerText())) throw new Error(`the garage's line reads ${spaced(await row.innerText())}`);

  const costAfter = await cost();
  if (costAfter !== costBefore) throw new Error(`paying moved the repair's cost: ${costBefore} → ${costAfter}`);
  log(`the repair cost ${costBefore} before and after the payments`);
};

async function signInAs(page: Page, role: string) {
  const account = resolveAccount(role);
  await signOutThroughNameMenu(page);
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(account.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

export default flow;
