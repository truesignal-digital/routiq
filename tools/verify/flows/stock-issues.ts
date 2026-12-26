import { openSidebar, type DriveScript } from "../browser.js";

type Movement = {
  id: string;
  kind: string;
  quantity: number;
  valueMinor: number;
  flags: string[];
  returnedQuantity: number | null;
  reversesMovementId: string | null;
  asset: { assetCode: string } | null;
  workOrder: { number: number } | null;
};
type Part = { id: string; name: string; onHand: Array<{ branchCode: string; quantity: number }> };

/**
 * Take parts out of the store to a work order and to a vehicle, and return
 * some (#758). Preconditions after `pnpm verify up --reseed`: Stock on for
 * transports-ngwa (`pnpm --filter @routiq/api entitlement --workspace
 * transports-ngwa --enable-module INVENTORY --reason "test"` against the slot's database), a
 * part "Filtre à huile" (`create-inventory-item`) with parts in Douala's
 * store (`receive-stock`, e.g. 10 at 5 500), both through `pnpm verify api`.
 *
 * Every role that may (Technicien, Administrateur, Direction): VH003's
 * approved brake repair → Parts from the store → Take parts out → "fil" picks
 * Filtre à huile, the form shows the store's balance → 2 → the line is on the
 * work order and Douala's balance dropped by 2, the issue names the work
 * order and VH003 (`GET /v1/inventory-items/:id`, `…/movements?group=ISSUES`).
 * Then, except for the Technicien (who has no Money): VH003 → All actions →
 * Take parts out, 5 more than the store holds → the form warns, saves, and
 * the issue is flagged NEGATIVE_BALANCE; VH003's Money lists "Parts from the
 * store · Filtre à huile × n" for each, at the store's average price, once
 * (`GET /v1/finance/entries?assetId=`), and the company's Money list does not
 * (`GET /v1/finance/entries`); the item's history shows both
 * issues with their vehicle and work order; Return parts 1 from the work
 * order's line → a return row, the balance up by 1.
 * Desktop or `--viewport 390x844`, fr or en. Mutates the slot.
 * Run: pnpm verify drive flow:stock-issues --role technician --lang en --reel --viewport 390x844
 *      pnpm verify drive flow:stock-issues --role admin --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, nav, account }) => {
  const assets = await apiGet("/v1/assets?search=VH003");
  const vehicle = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find((a) => a.assetCode === "VH003");
  if (vehicle === undefined) throw new Error(`GET /v1/assets?search=VH003 → ${assets.status}, no VH003`);
  const orders = await apiGet(`/v1/work-orders?assetId=${vehicle.id}`);
  const order = ((orders.body as { items?: Array<{ id: string; number: number; status: string }> }).items ?? []).find(
    (candidate) => candidate.status === "APPROVED",
  );
  if (order === undefined) throw new Error(`GET /v1/work-orders → ${orders.status}, VH003 has no approved work order`);
  const items = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("filtre a huile")}`);
  const found = ((items.body as { items?: Array<{ id: string; name: string }> }).items ?? []).find((c) => c.name === "Filtre à huile");
  if (found === undefined) throw new Error(`GET /v1/inventory-items → ${items.status}, no Filtre à huile (see the preconditions)`);
  const balance = async () => {
    const part = (await apiGet(`/v1/inventory-items/${found.id}`)).body as Part;
    return part.onHand.filter((store) => store.branchCode === "DLA").reduce((sum, store) => sum + store.quantity, 0);
  };
  const issues = async () =>
    ((await apiGet(`/v1/inventory-items/${found.id}/movements?group=ISSUES`)).body as { items?: Movement[] }).items ?? [];

  // 1. The work order in progress takes 2.
  const before = await balance();
  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await nav(`/assets/${vehicle.id}/maintenance?panel=work_order:${order.id}`);
  const panel = page.getByRole("dialog").last();
  const parts = panel.locator("[data-slot='work-order-parts']");
  await parts.waitFor();
  await quiet();
  await parts.scrollIntoViewIfNeeded();
  await shot("work-order-parts", {
    caption: "VH003's brake repair is in progress: its Items from the store section offers Take items out",
    highlight: parts,
  });

  await parts.getByRole("button", { name: t("Sortir des articles", "Take items out"), exact: true }).click();
  const picker = panel.getByLabel(t("Article", "Item"), { exact: false }).first();
  await picker.click();
  await picker.pressSequentially("fil", { delay: 120 });
  const option = page.getByRole("option", { name: /Filtre à huile/ }).first();
  await option.waitFor();
  await option.click();
  const help = panel.getByText(new RegExp(`${t("En magasin", "In store")}\\s?: ${before} `));
  await help.waitFor();
  await panel.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("2");
  await shot("issue-to-work-order", {
    caption: `Take items out on the work order: Filtre à huile, ${before} in Douala's store, 2 out`,
    highlight: panel,
  });
  await panel.getByRole("button", { name: t("Sortir les articles", "Take the items out"), exact: true }).click();
  const line = parts.locator("li").filter({ hasText: "Filtre à huile" }).first();
  await line.waitFor();
  await quiet();
  await parts.scrollIntoViewIfNeeded();
  await shot("on-work-order", { caption: "The work order lists Filtre à huile, 2 out of the store", highlight: parts });

  const afterWorkOrder = await balance();
  if (afterWorkOrder !== before - 2) throw new Error(`Douala's balance went from ${before} to ${afterWorkOrder}, not down by 2`);
  const toOrder = (await issues()).find((m) => m.kind === "ISSUE" && m.workOrder?.number === order.number && m.quantity === -2);
  if (toOrder === undefined || toOrder.asset?.assetCode !== "VH003") throw new Error("no issue of 2 naming the work order and VH003");
  log(`api cross-check: Douala ${before} → ${afterWorkOrder}; issue ${toOrder.id} −2 to work order #${order.number} on VH003, ${-toOrder.valueMinor} XAF`);

  if (account.role === "TECHNICIAN") {
    // The Technicien has no Money; the cost is checked by Direction's run.
    await page.keyboard.press("Escape");
    return;
  }

  // 2. Straight to the vehicle, more than the store holds.
  await page.keyboard.press("Escape");
  await parts.waitFor({ state: "detached" });
  const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
  await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
  await page
    .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
    .getByRole("button", { name: new RegExp(t("Sortir des articles", "Take items out")) })
    .click();
  const form = page.getByRole("dialog", { name: t("Sortir des articles", "Take items out") });
  await form.waitFor();
  const vehiclePicker = form.getByLabel(t("Article", "Item"), { exact: false }).first();
  await vehiclePicker.click();
  await vehiclePicker.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  const over = Math.max(afterWorkOrder, 0) + 5;
  await form.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill(String(over));
  const warning = form.locator("[data-slot='issue-below-balance']");
  await warning.waitFor();
  await shot("below-balance", {
    caption: `Straight to VH003, ${over} when the store holds ${afterWorkOrder}: the form warns the balance goes below zero, and still saves`,
    highlight: warning,
  });
  await form.getByRole("button", { name: t("Sortir les articles", "Take the items out"), exact: true }).click();
  await form.waitFor({ state: "detached" });
  await quiet();
  await shot("saved-with-warning", { caption: "Saved; the toast says the store's balance is below zero" });

  const flagged = (await issues()).find((m) => m.kind === "ISSUE" && m.workOrder === null && m.quantity === -over);
  if (flagged === undefined || !flagged.flags.includes("NEGATIVE_BALANCE")) throw new Error(`the issue of ${over} is not flagged NEGATIVE_BALANCE`);
  log(`api cross-check: issue ${flagged.id} −${over} straight to VH003, flagged NEGATIVE_BALANCE, ${-flagged.valueMinor} XAF`);

  // 3. The vehicle's Money shows each once; the company list does not.
  await nav(`/assets/${vehicle.id}/money`);
  const storeRows = page.getByText(new RegExp(`${t("Articles du magasin", "Items from the store")} · Filtre à huile × (2|${over})`));
  await storeRows.first().waitFor();
  await quiet();
  await shot("vehicle-money", {
    caption: "VH003's Money: Items from the store · Filtre à huile × 2 and × the rest, each at the store's average price",
    highlight: storeRows.first(),
  });
  type Entry = { id: string; entryNumber: string; assetShareMinor: number | null; stockMovement?: { id: string } };
  // The entries read answers under `entries`, its legacy key.
  const entriesOf = (body: unknown) => (body as { entries?: Entry[] }).entries ?? [];
  const onVehicle = entriesOf((await apiGet(`/v1/finance/entries?assetId=${vehicle.id}&limit=100`)).body);
  for (const issue of [toOrder, flagged]) {
    const rows = onVehicle.filter((entry) => entry.stockMovement?.id === issue.id);
    if (rows.length !== 1 || rows[0]?.assetShareMinor !== -issue.valueMinor) {
      throw new Error(`the vehicle's Money holds ${rows.length} rows for issue ${issue.id}, not one at ${-issue.valueMinor}`);
    }
  }
  const company = entriesOf((await apiGet("/v1/finance/entries?limit=100")).body);
  if (company.length === 0) throw new Error("the company's Money list read returned nothing");
  if (company.some((entry) => entry.stockMovement !== undefined)) throw new Error("the company's Money list shows an allocation");
  log("api cross-check: one vehicle Money row per issue at its cost; none in the company list");

  // 4. The part's history, and a return from the work order.
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  await page.getByRole("tab", { name: t("Articles", "Items"), exact: true }).click();
  const find = page.getByLabel(t("Trouver ou ajouter un article", "Find or add an item"));
  await find.click();
  await find.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  const history = page.locator("[data-slot='item-history']");
  await history.waitFor();
  await history.getByText("VH003").first().waitFor();
  await quiet();
  await shot("item-history", {
    caption: "The item's history: each issue with its date, VH003, the work order, and the flag",
    highlight: history,
  });

  await nav(`/assets/${vehicle.id}/maintenance?panel=work_order:${order.id}`);
  const again = page.getByRole("dialog").last().locator("[data-slot='work-order-parts']");
  await again.waitFor();
  await again.getByRole("button", { name: t("Retourner des articles", "Return items"), exact: true }).first().click();
  const returnForm = page.getByRole("dialog").last();
  await returnForm.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("1");
  await shot("return-form", { caption: "Return items: 1 of the 2 was not fitted and goes back to the store", highlight: returnForm });
  const beforeReturn = await balance();
  await returnForm.getByRole("button", { name: t("Retourner les articles", "Return the items"), exact: true }).click();
  await page.getByRole("dialog").last().locator("[data-slot='work-order-parts']").getByText(/1 (back|retourné)/).first().waitFor();
  await quiet();
  await page.getByRole("dialog").last().locator("[data-slot='work-order-parts']").scrollIntoViewIfNeeded();
  await shot("returned", { caption: "The work order's line says 1 back; the store holds 1 more", highlight: page.getByRole("dialog").last() });

  const afterReturn = await balance();
  const returned = (await issues()).find((m) => m.kind === "RETURN" && m.reversesMovementId === toOrder.id);
  if (afterReturn !== beforeReturn + 1 || returned === undefined || returned.quantity !== 1) {
    throw new Error(`after the return Douala holds ${afterReturn} (was ${beforeReturn}), return row ${returned?.id ?? "missing"}`);
  }
  log(`api cross-check: return ${returned.id} +1 against ${toOrder.id}, ${returned.valueMinor} XAF; Douala ${beforeReturn} → ${afterReturn}`);
};

export default flow;
