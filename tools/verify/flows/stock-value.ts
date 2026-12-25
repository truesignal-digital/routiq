import { openSidebar, type DriveScript } from "../browser.js";

type Summary = { storeValueMinor: number; partsInStock: number; negativeBalanceCount: number };
type Level = { id: string; name: string; quantity: number; averageUnitCostMinor: number | null; valueMinor: number | null; negativeBalance: boolean };
type Levels = { items: Level[]; valueShown: boolean; total: { valueMinor: number; includesFlagged: boolean; flaggedParts: number } | null };
type Ledger = { items: Array<{ kind: string; quantity: number; valueMinor: number | null; item: { name: string } }>; valueShown: boolean };

/**
 * The value of the parts in the store (#760) and the Movements tab. Preconditions after
 * `pnpm verify up --reseed`: the seeded store, and 2 of its "Balais d'essuie-glace", of
 * which it holds none, taken out straight to VH003 (`issue-stock` through
 * `pnpm verify api`), so that part is below zero and worth 0.
 *
 * Direction, the Administrateur or Finance: Stock opens on its Overview (the seeded value,
 * 1 part below zero) → Receive parts, Filtre à huile, 10 at 5 000 into Douala's store →
 * the store value is up by 50 000 → VH003 → Take parts out, Filtre à huile 4 → the store value
 * is down by what they cost (`GET /v1/stock/summary`) → Parts: Filtre à huile up by 6;
 * Balais −2 flagged Below zero; the total is the sum of the rows and says it
 * includes 1 part below zero (`GET /v1/stock/levels`) → Below zero keeps only Balais →
 * Movements: the receipt and both issues newest first, Taken out keeps the issues
 * (`GET /v1/stock/movements`). Run it with an account that may receive (not Finance).
 *
 * The Technicien (after a Direction run, without a reseed; mutates nothing): Stock opens
 * on Parts, with no Overview tab, quantities and the flag but no price or value; the
 * Movements tab has no value; the summary read answers 403.
 * Desktop or `--viewport 390x844`, fr or en.
 * Run: pnpm verify drive flow:stock-value --role director --lang en --reel
 *      pnpm verify drive flow:stock-value --role technician --lang en --reel --viewport 390x844
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, nav, account }) => {
  const summary = async () => (await apiGet("/v1/stock/summary")).body as Summary;
  const levels = async (query = "") => (await apiGet(`/v1/stock/levels${query}`)).body as Levels;
  const rowsOf = (scope: ReturnType<typeof page.locator>) => scope.locator("tr, [data-slot='data-table-row']");
  const tabs = page.locator("[data-slot='module-page-tabs']");

  if (account.role === "TECHNICIAN") {
    await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
    await page.waitForURL(/\/stock\/parts$/);
    const filters = rowsOf(page.locator("body")).filter({ hasText: "Filtre à huile" }).first();
    await filters.waitFor();
    await quiet();
    if ((await tabs.getByText(t("Vue d’ensemble", "Overview")).count()) > 0) throw new Error("the Technicien sees the Overview tab");
    if ((await rowsOf(page.locator("body")).filter({ hasText: /FCFA/ }).count()) > 0) throw new Error("the Technicien's items list shows an amount");
    await shot("technician-parts", {
      caption: "The Technicien opens Stock on Items: no Overview, quantities and the below-zero flag, no price or value",
      highlight: filters,
    });
    const read = await levels();
    if (read.valueShown || read.total !== null || read.items.some((row) => row.valueMinor !== null || row.averageUnitCostMinor !== null)) {
      throw new Error("GET /v1/stock/levels gives the Technicien value");
    }
    const refused = await apiGet("/v1/stock/summary");
    if (refused.status !== 403) throw new Error(`GET /v1/stock/summary → ${refused.status} for the Technicien, not 403`);
    await tabs.getByRole("tab", { name: t("Mouvements", "Movements") }).click();
    const moves = page.locator("[data-slot='stock-movements']");
    await rowsOf(moves).filter({ hasText: "Filtre à huile" }).first().waitFor();
    await quiet();
    if ((await moves.getByText(/FCFA/).count()) > 0) throw new Error("the Technicien's movements show an amount");
    await shot("technician-movements", { caption: "Movements for the Technicien: items and signed quantities, no value", highlight: moves });
    const ledger = (await apiGet("/v1/stock/movements")).body as Ledger;
    if (ledger.valueShown || ledger.items.some((row) => row.valueMinor !== null)) throw new Error("GET /v1/stock/movements gives the Technicien value");
    log("api cross-check: levels and movements carry no value for the Technicien; summary 403");
    return;
  }

  // 1. The Overview before anything is received.
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  const overview = page.locator("[data-slot='stock-overview']");
  const valueTile = overview.locator("[data-metric='store-value']");
  await overview.locator("[data-metric='negative'][data-tone='warning']").waitFor();
  await quiet();
  const start = await summary();
  const startFilter = (await levels()).items.find((row) => row.name === "Filtre à huile");
  if (startFilter === undefined || startFilter.valueMinor === null || start.negativeBalanceCount !== 1) {
    throw new Error(`the store starts with ${start.negativeBalanceCount} below zero (see the preconditions)`);
  }
  const shown = (minor: number) => new RegExp(`^${minor.toLocaleString("en-US").replaceAll(",", "\\s")}$`);
  await shot("overview-start", {
    caption: "Stock opens on its Overview: what the store is worth, and one item, Balais, below zero",
    highlight: overview,
  });

  // 2. Receive 10 filters at 5 000: 50 000 more.
  await page.getByRole("button", { name: t("Recevoir des articles", "Receive items"), exact: true }).first().click();
  const form = page.getByRole("dialog", { name: t("Recevoir des articles", "Receive items") });
  await form.waitFor();
  const part = form.getByLabel(t("Article", "Item"), { exact: false }).first();
  await part.click();
  await part.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  await form.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("10");
  await form.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).fill("5000");
  if ((await form.getByRole("radio", { name: "Douala", exact: true }).count()) > 0) await form.getByText("Douala", { exact: true }).click();
  await form.getByRole("combobox", { name: /Fournisseur|Supplier/ }).click();
  await page.getByPlaceholder(t("Rechercher un fournisseur", "Search a supplier")).fill("Auto Pièces Akwa");
  await page.getByRole("option", { name: /Auto Pièces Akwa/ }).click();
  await form.locator("[data-slot='receipt-total']").getByText(/50\s?000/).waitFor();
  await shot("receive", { caption: "Receive items: 10 Filtre à huile at 5 000 into Douala's store", highlight: form });
  await form.getByRole("button", { name: t("Recevoir les articles", "Receive the items"), exact: true }).click();
  await form.waitFor({ state: "detached" });
  const withReceipt = start.storeValueMinor + 50_000;
  await valueTile.getByText(shown(withReceipt)).waitFor();
  await quiet();
  await shot("overview-received", { caption: "The store is worth 50 000 FCFA more: 10 filters at 5 000", highlight: valueTile });
  const received = await summary();
  if (received.storeValueMinor !== withReceipt) throw new Error(`GET /v1/stock/summary says ${received.storeValueMinor}, not ${withReceipt}`);
  log("api cross-check: after receiving 10 at 5 000 the store value is up by 50 000");

  // 3. Take 4 out to VH003, at the average price of Douala's store.
  const assets = await apiGet("/v1/assets?search=VH003");
  const vehicle = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find((a) => a.assetCode === "VH003");
  if (vehicle === undefined) throw new Error(`GET /v1/assets?search=VH003 → ${assets.status}, no VH003`);
  await nav(`/assets/${vehicle.id}`);
  const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
  await more.or(page.getByRole("button", { name: t("Plus", "More"), exact: true })).first().waitFor();
  await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
  await page
    .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
    .getByRole("button", { name: new RegExp(t("Sortir des articles", "Take items out")) })
    .click();
  const issue = page.getByRole("dialog", { name: t("Sortir des articles", "Take items out") });
  await issue.waitFor();
  const issuePart = issue.getByLabel(t("Article", "Item"), { exact: false }).first();
  await issuePart.click();
  await issuePart.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  await issue.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("4");
  await shot("issue", { caption: "VH003 → Take items out: 4 Filtre à huile at the store's average price", highlight: issue });
  await issue.getByRole("button", { name: t("Sortir les articles", "Take the items out"), exact: true }).click();
  await issue.waitFor({ state: "detached" });
  await quiet();

  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  const taken = ((await apiGet("/v1/stock/movements?kind=ISSUE")).body as Ledger).items.find(
    (row) => row.item.name === "Filtre à huile" && row.quantity === -4,
  );
  if (taken === undefined || taken.valueMinor === null) throw new Error("GET /v1/stock/movements?kind=ISSUE has no issue of 4 Filtre à huile");
  const withIssue = withReceipt + taken.valueMinor;
  await valueTile.getByText(shown(withIssue)).waitFor();
  await quiet();
  await shot("overview-issued", { caption: "Back on Stock: 4 taken out, and the store is worth that much less", highlight: valueTile });
  const issued = await summary();
  if (issued.storeValueMinor !== withIssue) throw new Error(`GET /v1/stock/summary says ${issued.storeValueMinor}, not ${withIssue}`);
  log(`api cross-check: taking 4 out changed the store value by ${taken.valueMinor}`);

  // 4. The parts list: quantity, average, value; the total to the franc; the flag.
  await tabs.getByRole("tab", { name: t("Articles", "Items") }).click();
  const list = page.locator("body");
  const filters = rowsOf(list).filter({ hasText: "Filtre à huile" }).first();
  await filters.waitFor();
  const total = page.locator("[data-slot='stock-levels-total']");
  await total.locator("[data-slot='stock-levels-total-flagged']").waitFor();
  await quiet();
  await shot("parts-value", {
    caption: "Items: Filtre à huile up by 6, with its value; Balais −2 flagged Below zero",
    highlight: filters,
  });
  await total.scrollIntoViewIfNeeded();
  await shot("parts-total", {
    caption: "The total is the sum of the rows, and says it includes 1 item below zero",
    highlight: total,
  });
  const read = await levels();
  const filterRow = read.items.find((row) => row.name === "Filtre à huile");
  const wipers = read.items.find((row) => row.name === "Balais d'essuie-glace");
  const sum = read.items.reduce((acc, row) => acc + (row.valueMinor ?? 0), 0);
  const expected = { quantity: startFilter.quantity + 6, valueMinor: startFilter.valueMinor + 50_000 + taken.valueMinor };
  if (filterRow?.quantity !== expected.quantity || filterRow.valueMinor !== expected.valueMinor) {
    throw new Error(`Filtre à huile reads ${JSON.stringify(filterRow)}, not ${JSON.stringify(expected)}`);
  }
  if (wipers?.negativeBalance !== true || wipers.quantity !== -2) throw new Error(`Balais reads ${JSON.stringify(wipers)}, not −2 flagged`);
  if (read.total?.valueMinor !== sum || read.total.includesFlagged !== true || read.total.flaggedParts !== 1) {
    throw new Error(`the total ${JSON.stringify(read.total)} is not the rows' sum ${sum} with 1 flagged item`);
  }
  log(`api cross-check: levels total ${sum} = sum of rows; Filtre à huile ${expected.quantity} for ${expected.valueMinor}; Balais −2 flagged`);

  await page.getByRole("radio", { name: t("Sous zéro", "Below zero"), exact: true }).click();
  await page.waitForURL(/show=negative/);
  await rowsOf(list).filter({ hasText: "Balais" }).first().waitFor();
  await rowsOf(list).filter({ hasText: "Filtre à huile" }).first().waitFor({ state: "detached" });
  await quiet();
  await shot("below-zero", { caption: "Below zero keeps only Balais, the item to count", highlight: rowsOf(list).filter({ hasText: "Balais" }).first() });

  // 5. Movements: every movement of the store, newest first, by kind.
  await tabs.getByRole("tab", { name: t("Mouvements", "Movements") }).click();
  const moves = page.locator("[data-slot='stock-movements']");
  await rowsOf(moves).filter({ hasText: "Auto Pièces Akwa" }).first().waitFor();
  await quiet();
  await shot("movements", {
    caption: "Movements: the receipt of 10 from Auto Pièces Akwa and the items taken out to VH003, newest first, with their value",
    highlight: moves,
  });
  await moves.getByRole("radio", { name: t("Sortis", "Taken out"), exact: true }).click();
  await page.waitForURL(/kind=ISSUE/);
  await rowsOf(moves).filter({ hasText: "Auto Pièces Akwa" }).first().waitFor({ state: "detached" });
  await quiet();
  await shot("movements-issues", { caption: "Taken out keeps only the issues: 4 Filtre à huile and 2 Balais to VH003", highlight: moves });
  const ledger = (await apiGet("/v1/stock/movements?kind=ISSUE")).body as Ledger;
  const issuedRows = ledger.items.map((row) => `${row.item.name} ${row.quantity}`);
  if (!issuedRows.includes("Filtre à huile -4") || !issuedRows.includes("Balais d'essuie-glace -2")) {
    throw new Error(`GET /v1/stock/movements?kind=ISSUE lists ${issuedRows.join(", ")}`);
  }
  log(`api cross-check: movements of kind ISSUE: ${issuedRows.join(", ")}`);
};

export default flow;
