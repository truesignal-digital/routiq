import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { openSidebar, signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { leaveSentForm } from "../report-problem.js";

/**
 * Ask to buy and approve (docs/specs/stock-management.md). Preconditions:
 * Stock and Purchasing on for transports-ngwa on this slot only
 * (`entitlement --enable-module INVENTORY`, then `PURCHASING`), the items
 * "Pneu 315/80 R22.5" and "Filtre à huile" and the supplier "Garage Akwa",
 * created with `create-inventory-item` and `register-supplier` through
 * `pnpm verify api`. The Technicien orders 8 tires at 150 000 and 10 filters
 * at 5 000 for Douala; the order waits and offers the requester no Approve.
 * The Administrateur opens it from Stock › Purchase orders and approves it.
 * The Technicien then receives the delivery: 7 good tires, 1 damaged, every
 * filter; the order is partly received (`GET /v1/purchase-orders/:id`). Run
 * with `--role technician`.
 * Desktop or `--viewport 390x844`, fr or en. Mutates the slot (one order).
 */
const flow: DriveScript = async ({ page, nav, t, shot, quiet, log, apiGet }) => {
  await openOrders(page, t);
  await quiet();
  await page.getByRole("button", { name: t("Nouveau bon de commande", "New purchase order") }).first().click();
  const form = page.getByRole("dialog", { name: t("Nouveau bon de commande", "New purchase order") });
  await form.waitFor();

  await pickItem(page, 0, "pneu", /Pneu 315\/80/);
  await form.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("8");
  await form.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).fill("150000");
  await form.getByRole("combobox", { name: t("Fournisseur", "Supplier") }).click();
  await page.getByRole("option", { name: /Garage Akwa/ }).click();
  const douala = form.getByRole("radio", { name: "Douala", exact: true });
  if ((await douala.count()) > 0) await form.getByText("Douala", { exact: true }).click();
  await form.getByRole("button", { name: t("Ajouter un article", "Add an item") }).click();
  await pickItem(page, 1, "fil", /Filtre à huile/);
  await form.getByLabel(t("Quantité", "Quantity"), { exact: true }).nth(1).fill("10");
  await form.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).nth(1).fill("5000");
  const total = form.locator("[data-slot='order-total']");
  await total.getByText(/1\s250\s000/).waitFor();
  await shot("order-form", {
    caption: "Hervé asks for 8 tires at 150 000 each and 10 oil filters at 5 000 each: 1 250 000 FCFA",
    highlight: total,
  });

  await form.getByRole("button", { name: t("Envoyer pour approbation", "Send for approval") }).click();
  await leaveSentForm({ t }, form);
  const block = page.locator("[data-slot='status-block']");
  // A phone moves the block's buttons to the bottom bar.
  const action = (name: string) => page.getByRole("button", { name, exact: true });
  await block.waitFor();
  await quiet();
  const orderId = new URL(page.url()).pathname.split("/").pop();
  if ((await action(t("Approuver", "Approve")).count()) > 0) throw new Error("the requester is offered a decision on their own order");
  await shot("waiting", { caption: "The order waits. Hervé can't approve what he asked for", highlight: block });

  await signInAs(page, "admin");
  await openOrders(page, t);
  await quiet();
  const order = (await apiGet(`/v1/purchase-orders/${orderId}`)).body as { orderNumber: string; totalMinor: number };
  const row = page.getByRole("row").or(page.locator("[data-slot='data-table-row']")).filter({ hasText: order.orderNumber }).first();
  await row.waitFor();
  await shot("orders-list", { caption: "Boris, the administrator, sees it in Stock › Purchase orders", highlight: row });
  await page.getByRole("button", { name: new RegExp(`${order.orderNumber}$`) }).first().click();
  await action(t("Approuver", "Approve")).click();
  const decision = page.getByRole("dialog");
  await decision.getByRole("button", { name: t("Approuver la commande", "Approve the order") }).click();
  await leaveSentForm({ t }, decision);
  await block.getByText(/Boris/).waitFor();
  await quiet();
  await shot("approved", { caption: "Approved by Boris: the supplier can deliver", highlight: block });

  await page.getByRole("tab", { name: t("Historique", "History") }).click();
  await quiet();
  await shot("history", { caption: "The history names who sent it and who approved it" });

  const approved = (await apiGet(`/v1/purchase-orders/${orderId}`)).body as { status: string; totalMinor: number };
  if (approved.status !== "APPROVED" || approved.totalMinor !== 1_250_000) {
    throw new Error(`GET /v1/purchase-orders/${orderId}: ${approved.status}, ${approved.totalMinor}`);
  }
  log(`order ${order.orderNumber} approved at ${approved.totalMinor}`);

  // The delivery: 7 good tires, 1 damaged, every filter.
  await signInAs(page, "technician");
  await openOrders(page, t);
  await page.getByRole("button", { name: new RegExp(`${order.orderNumber}$`) }).first().click();
  await action(t("Recevoir une livraison", "Receive a delivery")).click();
  const receive = page.getByRole("dialog", { name: t("Recevoir une livraison", "Receive a delivery") });
  const tires = receive.getByRole("group", { name: /Pneu 315\/80/ });
  await tires.getByLabel(t("Entré au magasin", "Put in the store")).fill("7");
  await tires.getByLabel(t("Non accepté", "Not accepted"), { exact: true }).fill("1");
  await tires.getByText(t("Abîmé", "Damaged"), { exact: true }).click();
  await receive.getByLabel(t("Numéro du bon de livraison", "Delivery note number")).fill("BL-2214");
  await shot("receive", { caption: "Hervé receives the delivery: 7 good tires, 1 damaged, all the filters", highlight: tires });
  await receive.getByRole("button", { name: t("Entrer au magasin", "Put in the store") }).click();
  await receive.waitFor({ state: "detached" });
  await block.getByText(t("Reçue en partie.", "Partly received.")).waitFor();
  await quiet();
  await shot("partly-received", { caption: "7 of 8 tires are in the store; 1 is still expected", highlight: block });
  await page.getByRole("tab", { name: t("Livraisons", "Deliveries") }).click();
  await quiet();
  await shot("deliveries", { caption: "The delivery: what went into the store, what was refused and why" });

  const received = (await apiGet(`/v1/purchase-orders/${orderId}`)).body as {
    delivery: string;
    lines: { quantity: number; receivedQuantity: number }[];
    deliveries: { valueMinor: number }[];
  };
  const counts = received.lines.map((line) => `${line.receivedQuantity}/${line.quantity}`).join(" ");
  if (received.delivery !== "PARTIAL" || counts !== "7/8 10/10" || received.deliveries[0]?.valueMinor !== 1_100_000) {
    throw new Error(`GET /v1/purchase-orders/${orderId}: ${received.delivery}, ${counts}, ${received.deliveries[0]?.valueMinor}`);
  }
  log(`received ${counts}, worth ${received.deliveries[0].valueMinor}`);

  // One tire goes on VH003, and the vehicle carries its cost.
  await signInAs(page, "admin");
  const vehicles = (await apiGet("/v1/assets?search=VH003")).body as { items: { id: string }[] };
  const vehicleId = vehicles.items[0]?.id;
  if (vehicleId === undefined) throw new Error("GET /v1/assets?search=VH003 found no vehicle");
  await nav(`/assets/${vehicleId}`);
  const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
  const moreOnPhone = page.getByRole("button", { name: t("Plus", "More"), exact: true });
  await more.or(moreOnPhone).first().waitFor();
  await ((await more.isVisible()) ? more : moreOnPhone).click();
  await page
    .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
    .getByRole("button", { name: new RegExp(t("Sortir des articles", "Take items out")) })
    .click();
  const issue = page.getByRole("dialog", { name: t("Sortir des articles", "Take items out") });
  const item = issue.getByLabel(t("Article", "Item"), { exact: false }).first();
  await item.click();
  await item.pressSequentially("pneu", { delay: 80 });
  await page.getByRole("option", { name: /Pneu 315\/80/ }).first().click();
  await issue.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("1");
  await quiet();
  await shot("take-out", { caption: "Boris takes one tire out of the store for VH003", highlight: issue });
  await issue.getByRole("button", { name: t("Sortir les articles", "Take the items out"), exact: true }).click();
  await issue.waitFor({ state: "detached" });
  await nav(`/assets/${vehicleId}/money`);
  const cost = page.getByText(new RegExp(`${t("Articles du magasin", "Items from the store")} · Pneu 315/80 R22\\.5 × 1`)).first();
  await cost.waitFor();
  await quiet();
  await shot("vehicle-cost", { caption: "The tire's 150 000 FCFA is on VH003, once", highlight: cost });
};

async function openOrders(page: Page, t: (fr: string, en: string) => string) {
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  await page.getByRole("tab", { name: t("Bons de commande", "Purchase orders") }).click();
}

async function pickItem(page: Page, line: number, typed: string, name: RegExp) {
  const picker = page.locator("[data-slot='order-line']").nth(line).getByRole("combobox").first();
  await picker.click();
  await picker.pressSequentially(typed, { delay: 80 });
  await page.getByRole("option", { name }).first().click();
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
