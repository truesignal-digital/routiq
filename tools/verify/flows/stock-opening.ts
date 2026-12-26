import { openSidebar, type DriveScript } from "../browser.js";

type Summary = { storeValueMinor: number };
type Movement = {
  id: string;
  kind: string;
  opening: boolean;
  quantity: number;
  unitPriceMinor: number | null;
  valueMinor: number | null;
  supplierName: string | null;
};
type Entries = { items?: Array<{ id: string }> };

/**
 * Opening stock (owner decision 2026-12-15, docs/specs/stock.md): parts already
 * on the shelf at go-live enter the store at a price, with nothing in Money.
 * Preconditions after `pnpm verify up --reseed`, through real commands: Stock on
 * for transports-ngwa (`pnpm --filter @routiq/api entitlement --workspace
 * transports-ngwa --enable-module INVENTORY --reason "test"` against the slot's database) and a
 * part "Filtre à huile" (`create-inventory-item` through `pnpm verify api`),
 * with nothing in the store.
 *
 * As the Administrateur (or Direction): Stock opens on its Overview (store value
 * 0) → Items: pick "Filtre à huile" with "fil" → Opening stock from the item,
 * 10 at 5 000 → the item's history shows an "Opening stock" line with
 * 10 × 5 000 and no supplier → the store value is 50 000
 * (`GET /v1/stock/summary`) → the line opens
 * the opening stock, which says nothing is in Money → Money: no new entry
 * (`GET /v1/finance/entries` before and after; `GET /v1/stock/movements/:id`
 * has no entry). Desktop or `--viewport 390x844`, fr or en.
 * Mutates the slot (one opening receipt a run); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:stock-opening --role admin --lang en --reel
 *      pnpm verify drive flow:stock-opening --role admin --lang fr --reel --viewport 390x844
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, nav }) => {
  const summary = async () => (await apiGet("/v1/stock/summary")).body as Summary;
  const entryIds = async () =>
    new Set(((await apiGet("/v1/finance/entries?limit=100")).body as Entries).items?.map((entry) => entry.id) ?? []);
  const entriesBefore = await entryIds();

  // 1. The Overview before anything is on the books.
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  const overview = page.locator("[data-slot='stock-overview']");
  const valueTile = overview.locator("[data-metric='store-value']");
  await valueTile.waitFor();
  await quiet();
  const start = await summary();
  if (start.storeValueMinor !== 0) throw new Error(`the store starts at ${start.storeValueMinor}, not 0 (see the preconditions)`);
  await shot("overview-empty", { caption: "Stock opens on its Overview: the store is worth 0", highlight: valueTile });

  // 2. Record opening stock from the item: 10 Filtre à huile at 5 000.
  const tabs = page.locator("[data-slot='module-page-tabs']");
  await tabs.getByRole("tab", { name: t("Articles", "Items") }).click();
  const picker = page.getByLabel(t("Trouver ou ajouter un article", "Find or add an item"));
  await picker.click();
  await picker.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  const itemPanel = page.locator("[data-slot='item-panel']");
  const action = itemPanel.getByRole("button", { name: t("Stock d'ouverture", "Opening stock"), exact: true });
  await action.waitFor();
  await quiet();
  await shot("item-offers-opening", {
    caption: "Filtre à huile opens beside the list: a store that never held it offers Opening stock",
    highlight: action,
  });
  await action.click();
  const form = page.getByRole("dialog", { name: t("Saisir le stock d'ouverture", "Record opening stock") });
  await form.waitFor();
  const part = form.getByLabel(t("Article", "Item"), { exact: false }).first();
  if ((await part.inputValue()) !== "Filtre à huile") throw new Error(`the form opened with item "${await part.inputValue()}"`);
  await form.getByLabel(t("Quantité en rayon", "Quantity on the shelf"), { exact: true }).fill("10");
  await form.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).fill("5000");
  await form.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).blur();
  // With every branch in view the form asks which store holds the parts.
  if ((await form.getByRole("radio", { name: "Douala", exact: true }).count()) > 0) {
    await form.getByText("Douala", { exact: true }).click();
  }
  const total = form.locator("[data-slot='opening-total']");
  await total.getByText(/50\s?000/).waitFor();
  if ((await form.getByLabel(t("Fournisseur", "Supplier"), { exact: true }).count()) > 0) {
    throw new Error("the opening stock form asks for a supplier");
  }
  await shot("opening-form", {
    caption: "Record opening stock: 10 Filtre à huile at 5 000 makes 50 000; no supplier, no payment, nothing in Money",
    highlight: form,
  });
  await form.getByRole("button", { name: t("Saisir le stock d'ouverture", "Record opening stock"), exact: true }).click();
  await form.waitFor({ state: "detached" });

  // 3. The item's history: an "Opening stock" line.
  const row = page
    .locator("[data-slot='item-history'] li")
    .filter({ hasText: t("Stock d'ouverture", "Opening stock") })
    .first();
  await row.waitFor();
  await quiet();
  await shot("in-history", {
    caption: "The item's history shows the line as Opening stock: 10 × 5 000, no supplier",
    highlight: row,
  });

  // 4. The store value is 50 000.
  await page.keyboard.press("Escape");
  await itemPanel.waitFor({ state: "detached" });
  await tabs.getByRole("tab", { name: t("Vue d’ensemble", "Overview") }).click();
  await valueTile.getByText(/^50\s000$/).waitFor();
  await quiet();
  await shot("overview-50000", { caption: "The store value is 50 000 XAF: 10 filters at 5 000, from day one", highlight: valueTile });
  const after = await summary();
  if (after.storeValueMinor !== 50_000) throw new Error(`GET /v1/stock/summary says ${after.storeValueMinor}, not 50 000`);
  log("api cross-check: after the opening receipt the store value is 50 000");

  const items = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("filtre a huile")}`);
  const item = ((items.body as { items?: Array<{ id: string; name: string }> }).items ?? []).find(
    (candidate) => candidate.name === "Filtre à huile",
  );
  if (item === undefined) throw new Error(`GET /v1/inventory-items → ${items.status}, no Filtre à huile`);
  const history = await apiGet(`/v1/inventory-items/${item.id}/movements`);
  const opening = ((history.body as { items?: Movement[] }).items ?? []).find((movement) => movement.opening);
  if (
    opening === undefined ||
    opening.kind !== "RECEIPT" ||
    opening.quantity !== 10 ||
    opening.unitPriceMinor !== 5_000 ||
    opening.valueMinor !== 50_000 ||
    opening.supplierName !== null
  ) {
    throw new Error(`GET movements → ${history.status}: no opening receipt of 10 at 5 000 without a supplier`);
  }
  const detail = await apiGet(`/v1/stock/movements/${opening.id}`);
  if ((detail.body as { entry?: unknown }).entry !== null) {
    throw new Error(`GET /v1/stock/movements/${opening.id} → ${detail.status}: the opening stock has an entry in Money`);
  }

  // 5. The line opens the opening stock: nothing in Money.
  await tabs.getByRole("tab", { name: t("Articles", "Items") }).click();
  await picker.click();
  await picker.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  await row.getByRole("button").first().click();
  const panel = page.getByRole("dialog", { name: t("Stock d'ouverture", "Opening stock"), exact: true });
  await panel.waitFor();
  await panel.locator("[data-slot='opening-no-money']").waitFor();
  await quiet();
  await shot("opening-panel", {
    caption: "The opening stock opens: 10 at 5 000 in Douala's store, and nothing in Money",
    highlight: panel,
  });
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });

  // 6. Money has no new entry.
  const entriesAfter = await entryIds();
  const added = [...entriesAfter].filter((id) => !entriesBefore.has(id));
  if (added.length > 0) throw new Error(`Money gained ${added.length} entries: ${added.join(", ")}`);
  log(`api cross-check: opening receipt ${opening.id} 10 × 5 000 = 50 000, no entry, Money unchanged`);
  await nav("/finance/entries");
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  await quiet();
  await shot("money-unchanged", {
    caption: "In Money nothing was added: those items were paid for before ROUTIQ",
  });
};

export default flow;
