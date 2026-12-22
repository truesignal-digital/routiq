import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { openSidebar, signOutThroughNameMenu, type DriveScript } from "../browser.js";

/**
 * Stock moves from Douala to Yaoundé (docs/specs/stock-management.md,
 * "Transfer orders"). The Technicien asks for 2 tires and 4 filters; the
 * Administrateur approves; the Technicien dispatches from Douala; Yaoundé's
 * Administrateur counts 3 of the 4 filters and confirms, and the last one
 * stays in transit until Direction says it was lost. Cross-checked on
 * `GET /v1/transfer-orders/:id`. Precondition: Stock on, and Pneu 315/80 R22.5
 * and Filtre à huile in Douala's store. Run with `--role technician`.
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  page.setDefaultTimeout(6000);
  await openTransfers(page, t);
  await page.getByRole("button", { name: t("Nouvel ordre de transfert", "New transfer order") }).first().click();
  const form = page.getByRole("dialog", { name: t("Nouvel ordre de transfert", "New transfer order") });
  await form.getByRole("group", { name: t("De", "From"), exact: true }).getByText("Douala", { exact: true }).click();
  await form.getByRole("group", { name: t("Vers", "To"), exact: true }).getByText("Yaoundé", { exact: true }).click();
  const lines = form.locator("[data-slot='transfer-line']");
  await fillLine(page, lines.nth(0), t, "pneu", /Pneu 315\/80/, "2");
  await form.getByRole("button", { name: t("Ajouter une ligne", "Add a line") }).click();
  await fillLine(page, lines.nth(1), t, "filtre", /Filtre à huile/, "4");
  await quiet();
  await shot("ask", { caption: "Hervé asks for 2 tires and 4 filters from Douala to Yaoundé", highlight: form });
  await form.getByRole("button", { name: t("Envoyer pour approbation", "Send for approval"), exact: true }).click();
  await form.waitFor({ state: "detached" });
  await quiet();
  const transferId = new URL(page.url()).pathname.split("/").pop() ?? "";
  const block = page.locator("[data-slot='status-block']");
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
  await block.getByRole("button", { name: t("Approuver", "Approve"), exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: t("Approuver le transfert", "Approve the transfer") }).click();
  await block.getByRole("button", { name: t("Expédier", "Dispatch"), exact: true }).waitFor();
  await quiet();
  await shot("approved", { caption: "Boris approves; Douala can load", highlight: block });

  await reopen("technician");
  await block.getByRole("button", { name: t("Expédier", "Dispatch"), exact: true }).click();
  const dispatch = page.getByRole("dialog");
  await shot("dispatch", { caption: "Hervé records what was loaded in Douala", highlight: dispatch });
  await dispatch.getByRole("button", { name: t("Expédier", "Dispatch"), exact: true }).click();
  await dispatch.waitFor({ state: "detached" });
  await quiet();
  await shot("in-transit", { caption: "6 units are on the road, out of Douala's store", highlight: block });
  await expectState("IN_TRANSIT", 6);

  await reopen("admin-yde");
  await block.getByRole("button", { name: t("Confirmer l'arrivée", "Confirm arrival"), exact: true }).click();
  const arrival = page.getByRole("dialog");
  await arrival.getByLabel("Filtre à huile").fill("3");
  await shot("arrival", { caption: "Amadou, in Yaoundé, counts both tires but only 3 filters", highlight: arrival });
  await arrival.getByRole("button", { name: t("Confirmer l'arrivée", "Confirm arrival"), exact: true }).click();
  await arrival.waitFor({ state: "detached" });
  await quiet();
  await shot("one-missing", { caption: "5 arrived; 1 filter is still in transit" });
  await expectState("IN_TRANSIT", 1);

  await reopen("director");
  await block.getByRole("button", { name: t("Régler les manquants", "Settle missing units"), exact: true }).click();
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
  await page.getByLabel(/^(Espace de travail|Workspace)$/).fill(account.workspace);
  await page.getByLabel(/^(Nom d'utilisateur|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

export default flow;
