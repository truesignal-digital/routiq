import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { openSidebar, signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { leaveSentForm } from "../report-problem.js";

/**
 * Stock moves from Douala to Yaoundé (docs/specs/stock-management.md,
 * "Transfer orders"). Yaoundé's Administrateur, who holds only that branch,
 * is refused more filters than Douala can give, then asks for 2 tires and 4
 * filters; the Administrateur approves; the Technicien
 * dispatches from Douala; Yaoundé counts 3 of the 4 filters and confirms, and
 * the last one stays in transit until Direction says it was lost. Cross-checked on
 * `GET /v1/transfer-orders/:id`. Precondition: Stock on, and Pneu 315/80 R22.5
 * and Filtre à huile in Douala's store. Run with `--role admin-yde`.
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  await openTransfers(page, t);
  await page.getByRole("button", { name: t("Nouvel ordre de transfert", "New transfer order") }).first().click();
  const form = page.getByRole("dialog", { name: t("Nouvel ordre de transfert", "New transfer order") });
  await form.getByRole("group", { name: t("De", "From"), exact: true }).getByText("Douala", { exact: true }).click();
  await form.getByRole("group", { name: t("Vers", "To"), exact: true }).getByText("Yaoundé", { exact: true }).click();
  const lines = form.locator("[data-slot='transfer-line']");
  await fillLine(page, lines.nth(0), t, "pneu", /Pneu 315\/80/, "2");
  await form.getByRole("button", { name: t("Ajouter un article", "Add an item") }).click();
  await fillLine(page, lines.nth(1), t, "filtre", /Filtre à huile/, "9999");
  await form.getByText(t("Disponible à Douala", "Available in Douala"), { exact: false }).nth(1).waitFor();
  await form.getByRole("button", { name: t("Envoyer pour approbation", "Send for approval"), exact: true }).click();
  await form.getByText(t("1 point à corriger", "1 thing to fix"), { exact: false }).waitFor();
  await quiet();
  await shot("over-available", { caption: "Douala does not have 9,999 filters, so nothing is sent", highlight: lines.nth(1) });
  await lines.nth(1).getByLabel(t("Quantité", "Quantity"), { exact: false }).fill("4");
  await quiet();
  await shot("ask", { caption: "Amadou, in Yaoundé, asks Douala for 2 tires and 4 filters", highlight: form });
  await form.getByRole("button", { name: t("Envoyer pour approbation", "Send for approval"), exact: true }).click();
  await leaveSentForm({ t }, form);
  await quiet();
  const transferId = new URL(page.url()).pathname.split("/").pop() ?? "";
  const block = page.locator("[data-slot='status-block']");
  // A phone moves the block's buttons to the bottom bar.
  const action = (name: string) => page.getByRole("button", { name, exact: true });
  await shot("waiting", { caption: "The transfer waits for a second person in Douala; nothing has moved", highlight: block });

  const read = async () =>
    (await apiGet(`/v1/transfer-orders/${transferId}`)).body as {
      transferNumber: number;
      status: string;
      inTransitUnits: number;
    };
  const reopen = async (role: string) => {
    await signInAs(page, role);
    await openTransfers(page, t);
    await page.getByRole("button", { name: new RegExp(String((await read()).transferNumber).padStart(4, "0")) }).first().click();
    await block.waitFor();
  };
  const expectState = async (status: string, inTransit: number) => {
    const now = await read();
    if (now.status !== status || now.inTransitUnits !== inTransit) {
      throw new Error(`GET /v1/transfer-orders/${transferId}: ${now.status}, ${now.inTransitUnits} in transit`);
    }
    log(`${status}, ${now.inTransitUnits} in transit`);
  };
  await expectState("WAITING_APPROVAL", 0);

  await reopen("admin");
  await action(t("Approuver", "Approve")).click();
  const approve = page.getByRole("dialog").getByRole("button", { name: t("Approuver le transfert", "Approve the transfer") });
  const approveHeight = (await approve.boundingBox())?.height ?? 0;
  if (approveHeight < 40) throw new Error(`the approve button is ${approveHeight} px tall, too small to tap`);
  await approve.click();
  await leaveSentForm({ t }, page.getByRole("dialog"));
  await action(t("Expédier", "Dispatch")).waitFor();
  await quiet();
  await shot("approved", { caption: "Boris approves; Douala can load", highlight: block });

  await reopen("technician");
  await action(t("Expédier", "Dispatch")).click();
  const dispatch = page.getByRole("dialog");
  await shot("dispatch", { caption: "Hervé records what was loaded in Douala", highlight: dispatch });
  await dispatch.getByRole("button", { name: t("Expédier", "Dispatch"), exact: true }).click();
  await leaveSentForm({ t }, dispatch);
  await quiet();
  await shot("in-transit", { caption: "6 units are on the road, out of Douala's store", highlight: block });
  await expectState("IN_TRANSIT", 6);

  await reopen("admin-yde");
  await action(t("Confirmer l'arrivée", "Confirm arrival")).click();
  const arrival = page.getByRole("dialog");
  await arrival.getByLabel("Filtre à huile").fill("3");
  await shot("arrival", { caption: "Amadou, in Yaoundé, counts both tires but only 3 filters", highlight: arrival });
  await arrival.getByRole("button", { name: t("Confirmer l'arrivée", "Confirm arrival"), exact: true }).click();
  await arrival.waitFor({ state: "detached" });
  await quiet();
  await shot("one-missing", { caption: "5 arrived; 1 filter is still in transit" });
  await expectState("IN_TRANSIT", 1);

  await reopen("director");
  await action(t("Régler les manquants", "Settle missing units")).click();
  const settle = page.getByRole("dialog");
  await settle.getByText(t("Perdu", "Lost"), { exact: true }).click();
  await settle.getByLabel(t("Motif", "Reason"), { exact: false }).fill("Carton ouvert à l'arrivée");
  await shot("settle", { caption: "Émilienne, who handled neither end, says the last filter was lost", highlight: settle });
  await settle.getByRole("button", { name: t("Régler les manquants", "Settle missing units"), exact: true }).click();
  await settle.waitFor({ state: "detached" });
  await quiet();
  await page.getByRole("tab", { name: t("Historique", "History") }).click();
  await quiet();
  await shot("history", { caption: "The transfer is complete, with who did each step" });
  await expectState("COMPLETE", 0);
};

type Translate = (fr: string, en: string) => string;

async function openTransfers(page: Page, t: Translate): Promise<void> {
  const sidebar = await openSidebar(page);
  await sidebar.getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("tab", { name: t("Ordres de transfert", "Transfer orders") }).click();
}

async function fillLine(page: Page, line: ReturnType<Page["locator"]>, t: Translate, typed: string, option: RegExp, quantity: string) {
  const item = line.getByRole("combobox");
  await item.click();
  await item.pressSequentially(typed, { delay: 80 });
  await page.getByRole("option", { name: option }).first().click();
  await line.getByLabel(t("Quantité", "Quantity"), { exact: false }).fill(quantity);
}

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
