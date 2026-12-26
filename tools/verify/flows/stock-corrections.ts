import { randomUUID } from "node:crypto";
import type { Locator } from "playwright-core";
import { openSidebar, type DriveContext, type DriveScript } from "../browser.js";
import { leaveSentForm } from "../report-problem.js";

type Level = { id: string; quantity: number; valueMinor: number | null };
type Movement = {
  kind: string;
  quantity: number;
  valueMinor: number | null;
  count?: { countedQuantity: number; systemQuantity: number } | null;
};
type Count = { status: string; item: { id: string }; countedQuantity: number; systemQuantity: number; differenceQuantity: number };

/**
 * Three ways a store's figures went wrong and are put right (docs/specs/stock.md).
 * Arranges its own items through real commands, with a free name each run, so it
 * needs no reseed. Precondition: Stock on for transports-ngwa
 * (`pnpm --filter @routiq/api entitlement --workspace transports-ngwa
 * --enable-module INVENTORY` against the slot's database).
 *
 * As the Administrateur, who may do all three (Direction doesn't count).
 *
 * 1. Six alternators went out at 150 000 when the store held one. Receive 6 at
 *    120 000 → the one left is worth 120 000 and the history says the
 *    value was corrected by 150 000 → Take it out works, and the store is worth 0.
 * 2. A count of 7 against 8, Lost, while two leave the store: it is refused, the
 *    form keeps 7 without its reason and shows 6 in the system → count again, 5,
 *    Lost → saved as −1.
 * 3. Cancel a receipt whose items already left: the form says where the balance goes.
 *
 * Checks nothing on a build older than the fix, so it records the before run of
 * `pnpm verify reel --before` too: pass BEFORE=1.
 * Desktop or `--viewport 390x844`, fr or en. Mutates the slot.
 * Run: pnpm verify drive flow:stock-corrections --role admin --lang en --reel
 */
const flow: DriveScript = async (ctx) => {
  const { page, t, shot, quiet, log, apiGet, nav } = ctx;
  const before = process.env["BEFORE"] === "1";
  const check = (holds: boolean, message: string) => {
    if (holds) return;
    if (!before) throw new Error(message);
    log(`before: ${message}`);
  };

  const { alternator, pads, filter } = await arrange(ctx);
  const levelOf = async (id: string) =>
    ((await apiGet("/v1/stock/levels")).body as { items: Level[] }).items.find((row) => row.id === id);
  const historyOf = async (id: string) => ((await apiGet(`/v1/inventory-items/${id}/movements`)).body as { items: Movement[] }).items;

  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();

  const panel = page.locator("[data-slot='item-panel']");
  const openItem = async (name: string) => {
    if (await panel.isVisible()) {
      await page.getByRole("dialog").filter({ has: panel }).getByRole("button", { name: t("Fermer", "Close"), exact: true }).first().click();
      await panel.waitFor({ state: "detached" });
    }
    await nav("/stock/parts");
    const find = page.getByLabel(t("Trouver ou ajouter un article", "Find or add an item"));
    await find.click();
    await find.fill(name);
    await page.getByRole("option", { name: new RegExp(`^${name}(?! \\d)`) }).first().click();
    await panel.locator("[data-slot='item-history'] li").first().waitFor();
    await quiet();
  };
  const value = panel.locator("dl").first();
  const act = (fr: string, en: string) =>
    panel.locator("[data-slot='item-actions']").getByRole("button", { name: t(fr, en), exact: true }).click();
  const pickDouala = async (form: Locator) => {
    const douala = form.getByText("Douala", { exact: true });
    if (await douala.isVisible()) await douala.click();
  };

  // 1. The store owes five alternators; six arrive at a lower price.
  await openItem(alternator.name);
  await shot("below-zero", {
    caption: "Six alternators went out at 150 000 each when the store held one: it is at −5",
    highlight: value,
  });
  await act("Recevoir", "Receive");
  const receive = page.getByRole("dialog", { name: t("Recevoir des articles", "Receive items") });
  await receive.waitFor();
  await receive.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("6");
  await receive.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).fill("120000");
  await pickDouala(receive);
  await receive.getByRole("combobox", { name: /Fournisseur|Supplier/ }).click();
  await page.getByPlaceholder(t("Rechercher un fournisseur", "Search a supplier")).fill("Garage Akwa");
  await page.getByRole("option", { name: /Garage Akwa/ }).click();
  await receive.locator("[data-slot='receipt-total']").getByText(/720\s?000/).waitFor();
  await shot("receive", { caption: "The invoice arrives: 6 alternators at 120 000", highlight: receive });
  await receive.getByRole("button", { name: t("Recevoir les articles", "Receive the items"), exact: true }).click();
  await leaveSentForm({ t }, receive);
  await quiet();
  await shot("value-after-receipt", {
    caption: before ? "One alternator is left, and the store says it is worth −30 000" : "One alternator is left, worth the 120 000 it cost",
    highlight: value,
  });
  const received = await levelOf(alternator.id);
  check(received?.quantity === 1 && received.valueMinor === 120_000, `the alternator reads ${received?.quantity} worth ${received?.valueMinor}, not 1 worth 120 000`);
  const history = panel.locator("[data-slot='item-history']");
  const correction = history.locator("li").filter({ hasText: t("Valeur corrigée", "Value corrected") });
  if (!before) await correction.waitFor();
  await history.scrollIntoViewIfNeeded();
  await shot("history", {
    caption: before
      ? "The history holds the receipt, and nothing says the price was wrong"
      : "The history says why: the value was corrected by 150 000, and the quantity did not change",
    highlight: before ? history : correction,
  });
  const moved = (await historyOf(alternator.id)).find((row) => row.kind === "ADJUSTMENT");
  check(moved?.quantity === 0 && moved.valueMinor === 150_000, `the value correction reads ${JSON.stringify(moved)}, not 0 units for 150 000`);

  await act("Sortir", "Take out");
  const issue = page.getByRole("dialog", { name: t("Sortir des articles", "Take items out") });
  await issue.waitFor();
  await issue.getByRole("combobox", { name: t("Camion", "Truck") }).click();
  await page.getByRole("option", { name: /VH003/ }).first().click();
  await issue.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("1");
  await issue.getByRole("button", { name: t("Sortir les articles", "Take the items out"), exact: true }).click();
  if (before) {
    await issue.getByRole("alert").first().waitFor();
    await shot("take-out", { caption: "It can't be taken out: the app refuses it, and says to try again", highlight: issue.getByRole("alert").first() });
    await issue.getByRole("button", { name: t("Annuler", "Cancel"), exact: true }).click();
    await page.getByRole("button", { name: t("Abandonner", "Discard"), exact: true }).click();
    await issue.waitFor({ state: "detached" });
  } else {
    await leaveSentForm({ t }, issue);
    await quiet();
    await shot("take-out", { caption: "It can be taken out for VH003, at 120 000", highlight: value });
  }
  const emptied = await levelOf(alternator.id);
  check(emptied?.quantity === 0 && emptied.valueMinor === 0, `after the take-out the alternator reads ${emptied?.quantity} worth ${emptied?.valueMinor}`);

  await nav("/stock/movements?kind=ADJUSTMENT");
  if (!before) await page.getByText(t("Valeur corrigée", "Value corrected"), { exact: true }).first().waitFor();
  await quiet();
  await shot("movements", {
    caption: before ? "Movements, filtered to the counts: nothing explains the value" : "Movements › Adjustments lists it with its amount",
    highlight: before ? page.locator("[data-slot='stock-movements']") : page.locator("tr, [data-slot='data-table-row']").filter({ hasText: alternator.name }).first(),
  });

  // 2. Two leave the store while someone counts it.
  await openItem(pads.name);
  await act("Compter", "Count");
  const count = page.getByRole("dialog", { name: t("Compter un article", "Count an item") });
  await count.waitFor();
  await pickDouala(count);
  const shelf = count.getByLabel(t("Compté sur l'étagère", "Counted on the shelf"), { exact: false });
  await shelf.fill("7");
  await count.locator("[data-slot='count-difference']").getByText("−1").waitFor();
  const reason = count.getByRole("combobox", { name: new RegExp(t("Motif de l'écart", "Reason for the difference")) });
  const lost = async () => {
    await reason.click();
    await page.getByRole("option", { name: t("Perdu", "Lost"), exact: true }).click();
    await page.getByRole("listbox").waitFor({ state: "detached" });
  };
  await lost();
  await shot("counting", { caption: "Someone counts 7 brake pads; the system says 8, so one is lost", highlight: count });
  await command(ctx, "issue-stock", 1, {
    movementId: randomUUID(), entryId: randomUUID(), itemId: pads.id, quantity: 2, economicDate: today(), assetId: await vehicle(ctx),
  });
  if (!before) ctx.expectRefusal({ status: 409, url: /\/v1\/commands\/count-stock$/ });
  const save = count.getByRole("button", { name: t("Enregistrer l'inventaire", "Save the count"), exact: true });
  await save.click();
  if (before) {
    await leaveSentForm({ t }, count);
  } else {
    await count.getByRole("alert").first().waitFor();
    await count.locator("[data-slot='count-system']").getByText(/\b6\b/).waitFor();
    await quiet();
    await shot("count-refused", { caption: "Two went out meanwhile. The count is not saved: the form shows 6 and asks to count again", highlight: count });
    if ((await shelf.inputValue()) !== "7") throw new Error("the refused count lost what was typed");
    if ((await reason.innerText()).includes(t("Perdu", "Lost"))) throw new Error("the refused count kept the reason of a difference that is gone");
    await shelf.fill("5");
    await count.locator("[data-slot='count-difference']").getByText("−1").waitFor();
    await lost();
    await save.click();
    await leaveSentForm({ t }, count);
  }
  await nav("/stock/counts");
  await page.getByText(pads.name, { exact: true }).first().waitFor();
  await quiet();
  const waiting = ((await apiGet("/v1/stock/counts?status=SUBMITTED")).body as { items: Count[] }).items.find((row) => row.item.id === pads.id);
  await shot("count-to-approve", {
    caption: before ? "The count waits as one found, +1, with the reason Lost" : "Counted again, 5 against 6: one lost, −1, to approve",
    highlight: page.locator("tr, [data-slot='data-table-row']").filter({ hasText: pads.name }).first(),
  });
  check(waiting?.systemQuantity === 6 && waiting.differenceQuantity === -1, `the count reads ${JSON.stringify(waiting?.differenceQuantity)} against ${waiting?.systemQuantity}`);

  // 3. Cancel a receipt whose items already left.
  await openItem(filter.name);
  await panel.locator("[data-slot='item-history'] li").filter({ hasText: "Garage Akwa" }).getByRole("button").first().click();
  const receipt = page.getByRole("dialog").last();
  await receipt.getByRole("button", { name: t("Annuler la réception", "Cancel receipt"), exact: true }).click();
  await receipt.getByText(t("Saisie en double", "Entered twice"), { exact: true }).waitFor();
  await quiet();
  const warning = receipt.getByText(t("le stock du magasin est maintenant de 2", "the store's stock is now 2"), { exact: false });
  if (!before) await warning.waitFor();
  await shot("cancel-receipt", {
    caption: before
      ? "Cancelling a receipt of 10 when 2 are left: nothing says the store goes below zero"
      : "Cancelling a receipt of 10 when 2 are left: the form says the stock goes to −8 and what to do",
    highlight: before ? receipt : warning,
  });
  log(`api cross-check: ${alternator.name} ${received?.quantity} worth ${received?.valueMinor}; ${pads.name} counted ${waiting?.countedQuantity} against ${waiting?.systemQuantity}`);
};

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Douala" }).format(new Date());

async function command(ctx: DriveContext, name: string, version: number, payload: Record<string, unknown>): Promise<void> {
  const token = await ctx.page.evaluate(() => {
    const parsed = JSON.parse(window.localStorage.getItem("routiq.sessions.v1") ?? "{}") as { activeKey?: string; sessions?: Record<string, { token?: string }> };
    return parsed.activeKey === undefined ? undefined : parsed.sessions?.[parsed.activeKey]?.token;
  });
  if (token === undefined) throw new Error("no session token to arrange the store with");
  const response = await fetch(`${ctx.state.urls.api}/v1/commands/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ version, envelope: { commandId: randomUUID(), idempotencyKey: `stock-corrections-${randomUUID()}`, origin: "HUMAN_UI" }, payload }),
  });
  if (!response.ok) throw new Error(`${name} → ${response.status} ${await response.text()}`);
}

async function vehicle({ apiGet }: DriveContext): Promise<string> {
  const assets = await apiGet("/v1/assets?search=VH003");
  const found = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find((asset) => asset.assetCode === "VH003");
  if (found === undefined) throw new Error(`GET /v1/assets?search=VH003 → ${assets.status}, no VH003`);
  return found.id;
}

/** One alternator then six out; eight brake pads; ten filters received, eight out. */
async function arrange(ctx: DriveContext) {
  const { apiGet, t } = ctx;
  const listed = (await apiGet("/v1/inventory-items")).body as { items?: Array<{ name: string }> };
  const taken = new Set((listed.items ?? []).map((item) => item.name));
  const create = async (base: string) => {
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base} ${n}`;
    const id = randomUUID();
    await command(ctx, "create-inventory-item", 1, { id, name, unit: "PIECE" });
    return { id, name };
  };
  const suppliers = (await apiGet("/v1/suppliers")).body as { items?: Array<{ id: string; displayName: string }> };
  let supplierId = (suppliers.items ?? []).find((supplier) => supplier.displayName === "Garage Akwa")?.id;
  if (supplierId === undefined) {
    supplierId = randomUUID();
    await command(ctx, "register-supplier", 1, { supplierId, displayName: "Garage Akwa", kind: "PARTS_SELLER" });
  }
  const assetId = await vehicle(ctx);
  const opening = (itemId: string, quantity: number, unitPriceMinor: number) =>
    command(ctx, "record-opening-stock", 1, { movementId: randomUUID(), itemId, branchCode: "DLA", quantity, unitPriceMinor, economicDate: today() });
  const takeOut = (itemId: string, quantity: number) =>
    command(ctx, "issue-stock", 1, { movementId: randomUUID(), entryId: randomUUID(), itemId, quantity, economicDate: today(), assetId });

  const alternator = await create(t("Alternateur", "Alternator"));
  await opening(alternator.id, 1, 150_000);
  await takeOut(alternator.id, 6);
  const pads = await create(t("Plaquettes de frein", "Brake pads"));
  await opening(pads.id, 8, 12_000);
  const filter = await create(t("Filtre à huile", "Oil filter"));
  await command(ctx, "receive-stock", 2, {
    movementId: randomUUID(), entryId: randomUUID(), itemId: filter.id, branchCode: "DLA", quantity: 10, unitPriceMinor: 5_000, supplierId, paymentMethod: "CASH", economicDate: today(),
  });
  await takeOut(filter.id, 8);
  return { alternator, pads, filter };
}

export default flow;
