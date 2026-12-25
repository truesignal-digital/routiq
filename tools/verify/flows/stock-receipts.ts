import { openSidebar, type DriveScript } from "../browser.js";

/**
 * Receive parts into the store and cancel the receipt (#757). Precondition:
 * Stock on for transports-ngwa (`entitlement --enable-module INVENTORY`,
 * features/settings.md) and a part named "Filtre à huile", created with
 * `create-inventory-item` through `pnpm verify api`. As the Administrateur
 * (or Direction): pick "Filtre à huile" with "fil", Receive parts from it, 10
 * at 5 000 with a supplier from the list (created there when missing) and a warranty end date; the receipt is in the
 * part's Receipts list and its invoice is a posted 50 000 expense in Money
 * (`GET /v1/stock/movements/:id`, `GET /v1/finance/entries/:id`). Then Cancel
 * receipt, reason Entered twice: the list keeps the receipt, marked
 * cancelled, with the cancellation under it, and the invoice is cancelled in
 * Money. Desktop or `--viewport 390x844`, fr or en.
 * Mutates the slot (one receipt and its cancellation a run); reset with
 * `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:stock-receipts --role admin --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, nav }) => {
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  await quiet();
  // Stock opens on Overview for the roles that see its value; the picker is on Items.
  await page.getByRole("tab", { name: t("Articles", "Items"), exact: true }).click();
  await quiet();

  const picker = page.getByLabel(t("Trouver un article", "Find an item"));
  await picker.click();
  await picker.pressSequentially("fil", { delay: 120 });
  const oilFilter = page.getByRole("option", { name: /Filtre à huile/ }).first();
  await oilFilter.waitFor();
  await oilFilter.click();
  const picked = page.locator("[data-slot='picked-part']");
  await picked.getByText("Filtre à huile").first().waitFor();
  const receipts = page.locator("[data-slot='part-receipts']");
  // Table rows on a desktop, list rows on a phone.
  const rows = receipts.locator("tr, [data-slot='data-table-row']");
  await receipts.waitFor();
  await quiet();
  await shot("part-picked", {
    caption: "“fil” finds Filtre à huile; its page offers Receive items and lists its receipts",
    highlight: picked,
  });

  await picked.getByRole("button", { name: t("Réceptionner des articles", "Receive items"), exact: true }).click();
  const form = page.getByRole("dialog", { name: t("Réceptionner des articles", "Receive items") });
  await form.waitFor();
  const part = form.getByLabel(t("Article", "Item"), { exact: false }).first();
  if ((await part.inputValue()) !== "Filtre à huile") throw new Error(`the form opened with item "${await part.inputValue()}"`);
  await form.getByLabel(t("Quantité", "Quantity"), { exact: true }).fill("10");
  await form.getByLabel(t("Prix unitaire", "Unit price"), { exact: true }).fill("5000");
  // With every branch in view the form asks which store the parts went into.
  const douala = form.getByRole("radio", { name: "Douala", exact: true });
  if ((await douala.count()) > 0) await form.getByText("Douala", { exact: true }).click();
  // The supplier is picked from the list (ADR-0016); a reseeded slot has none,
  // so the picker creates it without leaving the form.
  const supplier = form.getByRole("combobox", { name: /Fournisseur|Supplier/ });
  await supplier.click();
  await page.getByPlaceholder(t("Rechercher un fournisseur", "Search a supplier")).fill("Auto Pièces Akwa");
  const existing = page.getByRole("option", { name: /Auto Pièces Akwa/ });
  const create = page.getByRole("button", {
    name: t("Créer le fournisseur « Auto Pièces Akwa »", "Create supplier “Auto Pièces Akwa”"),
  });
  await existing.or(create).first().waitFor();
  if (await existing.isVisible()) {
    await shot("supplier-found", { caption: "Auto Pièces Akwa is in the supplier list: pick it", highlight: existing });
    await existing.click();
  } else {
    await shot("supplier-missing", {
      caption: "Auto Pièces Akwa is not in the supplier list yet: create it from the form",
      highlight: create,
    });
    await create.click();
    await shot("supplier-create", { caption: "The name is kept, and it starts as a parts seller" });
    await page.getByRole("button", { name: t("Ajouter le fournisseur", "Add supplier"), exact: true }).click();
  }
  await supplier.filter({ hasText: "Auto Pièces Akwa" }).waitFor();
  const total = form.locator("[data-slot='receipt-total']");
  await total.getByText(/50\s?000/).waitFor();
  await shot("receive-form", {
    caption: "Receive items opens on Filtre à huile: 10 at 5 000 makes 50 000, into Douala's store, from Auto Pièces Akwa",
    highlight: total,
  });

  await form.getByRole("button", { name: /More details|Plus de détails/ }).click();
  const warrantyEnd = form.getByLabel(t("Fin de garantie", "Warranty ends"), { exact: true });
  await warrantyEnd.fill("30/06/2027");
  await warrantyEnd.blur();
  await shot("warranty", { caption: "The warranty end date folds under More details", highlight: warrantyEnd });

  await form.getByRole("button", { name: t("Réceptionner les articles", "Receive the items"), exact: true }).click();
  await form.waitFor({ state: "detached" });
  const row = rows.filter({ hasText: "Auto Pièces Akwa" }).first();
  await row.waitFor();
  await quiet();
  await shot("in-history", {
    caption: "The receipt is in the item's Receipts: date, supplier, 10, 5 000, 50 000, warranty end",
    highlight: row,
  });

  const items = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("filtre a huile")}`);
  const item = ((items.body as { items?: Array<{ id: string; name: string }> }).items ?? []).find(
    (candidate) => candidate.name === "Filtre à huile",
  );
  if (item === undefined) throw new Error(`GET /v1/inventory-items → ${items.status}, no Filtre à huile`);
  const before = await apiGet(`/v1/inventory-items/${item.id}/movements`);
  type Movement = { id: string; kind: string; quantity: number; valueMinor: number; supplierId: string | null; supplierName: string | null; warrantyEndDate: string | null; reversedByMovementId: string | null; reversesMovementId: string | null };
  const receipt = ((before.body as { items?: Movement[] }).items ?? []).find(
    (movement) => movement.kind === "RECEIPT" && movement.supplierName === "Auto Pièces Akwa" && movement.reversedByMovementId === null,
  );
  if (receipt === undefined || receipt.quantity !== 10 || receipt.valueMinor !== 50_000 || receipt.warrantyEndDate !== "2027-06-30") {
    throw new Error(`GET movements → ${before.status}: no receipt of 10 worth 50 000 with warranty to 2027-06-30`);
  }
  if (receipt.supplierId === null) throw new Error(`receipt ${receipt.id} names Auto Pièces Akwa as text, with no supplier from the list`);
  const detail = await apiGet(`/v1/stock/movements/${receipt.id}`);
  const entry = (detail.body as { entry?: { id: string; entryNumber: string; status: string } | null }).entry;
  if (entry === undefined || entry === null) throw new Error(`GET /v1/stock/movements/${receipt.id} → ${detail.status}, no invoice entry`);
  const posted = await apiGet(`/v1/finance/entries/${entry.id}`);
  const postedBody = posted.body as { status?: string; supplierId?: string | null; amountMinor?: number; category?: { code?: string } };
  if (postedBody.status !== "POSTED") throw new Error(`the invoice ${entry.entryNumber} is ${postedBody.status ?? posted.status}, not POSTED`);
  if (postedBody.supplierId !== receipt.supplierId) throw new Error(`the invoice ${entry.entryNumber} does not name the receipt's supplier`);
  log(`api cross-check: receipt ${receipt.id} 10 × 5 000 = 50 000, invoice ${entry.entryNumber} POSTED`);

  await row.getByRole("button").first().click();
  await page.getByRole("dialog", { name: t("Réception", "Receipt"), exact: true }).waitFor();
  // The same panel carries the receipt, then the cancel form, then the receipt again.
  const panel = page.getByRole("dialog").last();
  await panel.getByText(entry.entryNumber).first().waitFor();
  await quiet();
  await shot("receipt-panel", {
    caption: `The receipt opens: Auto Pièces Akwa, warranty to 30 June 2027, invoice ${entry.entryNumber} posted in Money`,
    highlight: panel,
  });

  await panel.getByRole("button", { name: t("Annuler la réception", "Cancel receipt"), exact: true }).click();
  await panel.getByText(t("Saisie en double", "Entered twice"), { exact: true }).click();
  await shot("cancel-form", {
    caption: "Cancel receipt: takes the 10 back out at 50 000 and cancels the invoice, reason Entered twice",
    highlight: panel,
  });
  await panel.getByRole("button", { name: t("Annuler la réception", "Cancel receipt"), exact: true }).click();
  await panel.getByText(t("Annulée", "Cancelled"), { exact: true }).first().waitFor();
  await quiet();
  await shot("receipt-cancelled", { caption: "The receipt stays, marked cancelled, and its invoice is cancelled", highlight: panel });

  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: t("Réception", "Receipt"), exact: true }).waitFor({ state: "detached" });
  const cancellation = rows.filter({ hasText: t("Annulation", "Cancellation") }).first();
  await cancellation.waitFor();
  await quiet();
  await shot("both-rows", {
    caption: "Receipts keeps the original, marked cancelled, and lists the cancellation of −10 under it",
    highlight: receipts,
  });

  const after = await apiGet(`/v1/inventory-items/${item.id}/movements`);
  const movements = (after.body as { items?: Movement[] }).items ?? [];
  const original = movements.find((movement) => movement.id === receipt.id);
  const reversal = movements.find((movement) => movement.reversesMovementId === receipt.id);
  if (original === undefined || reversal === undefined || original.reversedByMovementId !== reversal.id) {
    throw new Error(`GET movements → ${after.status}: the receipt and its reversal are not both there and linked`);
  }
  if (reversal.kind !== "RECEIPT_REVERSAL" || reversal.quantity !== -10 || reversal.valueMinor !== -50_000) {
    throw new Error(`the reversal is ${reversal.kind} ${reversal.quantity} worth ${reversal.valueMinor}, not −10 at −50 000`);
  }
  const reversed = await apiGet(`/v1/finance/entries/${entry.id}`);
  if ((reversed.body as { status?: string }).status !== "REVERSED") {
    throw new Error(`the invoice ${entry.entryNumber} is ${(reversed.body as { status?: string }).status}, not REVERSED`);
  }
  log(`api cross-check: reversal ${reversal.id} −10 at −50 000; invoice ${entry.entryNumber} REVERSED, original kept`);

  await nav(`/finance/entries/${entry.id}`);
  await page.getByText(entry.entryNumber).filter({ visible: true }).first().waitFor();
  await page.getByText(t("Annulée", "Cancelled"), { exact: true }).filter({ visible: true }).first().waitFor();
  await quiet();
  await shot("money-entry", {
    caption: `In Money the invoice ${entry.entryNumber}, Store purchases 50 000, is cancelled and kept`,
  });
};

export default flow;
