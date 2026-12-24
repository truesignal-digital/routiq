import { randomUUID } from "node:crypto";
import { mustCommand, readAs } from "../arrange.js";
import { apiEntries } from "../entries.js";
import { openSidebar, type DriveScript } from "../browser.js";

/**
 * Five small fixes found while testing the pilot train (#773), as the Administrateur:
 * - #774 the vehicle import preview names the asset code of a row To fix;
 * - #777 the Dashboard's missing-receipt sentence opens the rows it counts
 *   (Money › Entries, evidence=MISSING, this month), as many as it says;
 * - #775 Export to Excel says the file was downloaded, by name;
 * - #776 a rejected work order reads "Rejected" in its block, its badge and the filter;
 * - #780 the fuel form's receipt photo box scrolled into view ends above the
 *   sticky footer (the bottom sheet at 390 × 844; the side panel on a desktop).
 * Arranges one fuel expense without a receipt and one work order rejected
 * through the real commands; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:pilot-small-fixes --role admin --lang en --viewport 390x844 --reel
 *      (desktop works too; #780 is a phone bug)
 */
const flow: DriveScript = async ({ page, state, t, nav, shot, quiet, log, apiGet }) => {
  const wrong: string[] = [];
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  const rows = "[data-slot='data-table'] tbody tr, [data-slot='data-table-row']";
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" });

  // #774: a file with one ready row and one row To fix.
  await nav("/assets/import");
  await page.locator("input[type=file]").waitFor({ state: "attached", timeout: 15_000 });
  const csv = `${t("Code de l'actif;Classe d'actif;Agence", "Asset code;Asset class;Branch")}\nVH301;TRUCK;DLA\nVH302;TRUCK;NOWHERE\n`;
  await page.locator("input[type=file]").setInputFiles({ name: "trucks.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
  const fixRow = page.locator(rows).filter({ hasText: t("À corriger", "To fix") });
  await fixRow.first().waitFor({ timeout: 10_000 });
  const fixText = (await fixRow.first().innerText()).replace(/\s+/g, " ");
  log(`#774 row to fix: "${fixText}"`);
  if (!fixText.includes("VH302")) wrong.push(`#774: the row To fix does not name VH302: "${fixText}"`);
  await shot("import-to-fix", { caption: "Vehicle import: the row to fix names its asset code, VH302", highlight: fixRow.first() });

  // #777: one fuel expense this month with no receipt, so the sentence shows.
  await mustCommand(state, "finance", "record-expense", {
    entryId: randomUUID(),
    branchCode: "DLA",
    categoryCode: "FUEL",
    economicDate: today,
    counterpartyName: `Proof-777-${Date.now().toString(36)}`,
    amountMinor: 20_000,
    currency: "XAF",
    paymentMethod: "CASH",
    postings: [{ amountMinor: 20_000 }],
  });
  // A full load: the Dashboard read cached at sign-in predates the expense.
  await nav("/to-do");
  await page.reload();
  const sentence = page.locator("[data-slot='to-do-row']").filter({ hasText: t("reçu", "no receipt") }).getByRole("link").first();
  await sentence.waitFor({ timeout: 15_000 });
  await quiet();
  const said = Number(((await sentence.locator("xpath=ancestor::*[@data-slot='to-do-row'][1]").innerText()).match(/\d+/) ?? ["-1"])[0]);
  await shot("dashboard-missing-receipt", { caption: "To do: the missing-receipt line opens its entries", highlight: sentence });
  await sentence.click();
  await page.waitForURL(/\/finance\/entries\?.*evidence=MISSING/, { timeout: 10_000 });
  await page.locator(rows).first().waitFor();
  await quiet();
  const search = new URL(page.url()).search;
  const listed = await apiEntries(apiGet, search);
  log(`#777 sentence says ${said}; it opened ${search}; GET /v1/finance/entries${search} has ${listed.length}`);
  if (listed.length !== said) wrong.push(`#777: the sentence says ${said}, its rows are ${listed.length}`);
  await shot("missing-receipt-rows", { caption: `It opens Money › Entries filtered to the ${said} entries with no receipt` });

  // #775: Export to Excel, then the toast.
  // On a phone the button sits in the Filters sheet.
  if (phone) await page.getByRole("button", { name: new RegExp(`^${t("Filtres", "Filters")}`) }).first().click();
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await page.locator("[data-slot='entries-export']").first().click();
  const file = (await download).suggestedFilename();
  const toast = page.locator("[data-slot='toast']").filter({ hasText: file });
  await toast.waitFor({ timeout: 10_000 });
  const toastText = (await toast.innerText()).replace(/\s+/g, " ");
  log(`#775 downloaded ${file}; toast "${toastText}"`);
  if (!toastText.includes(t("Fichier Excel téléchargé", "Excel file downloaded"))) wrong.push(`#775: toast "${toastText}"`);
  await shot("export-toast", { caption: `Export to Excel now confirms: Excel file downloaded, ${file}`, highlight: toast });
  for (const close of await page.locator("[data-slot='toast'] [data-slot='toast-close']").all()) await close.click().catch(() => undefined);
  if (phone) await page.keyboard.press("Escape");

  // #776: a work order held for approval, then rejected.
  const assets = (await apiGet("/v1/assets?search=VH003")).body as { items: Array<{ id: string; assetCode: string }> };
  const truck = assets.items.find((a) => a.assetCode === "VH003");
  if (truck === undefined) throw new Error("VH003 not found");
  await mustCommand(state, "director", "update-approval-threshold", { commandType: "create-work-order", amountMaxMinor: 100_000 });
  const workOrderId = randomUUID();
  const description = `Proof 776: rebuild the gearbox (${new Date().toISOString().slice(11, 19)})`;
  await mustCommand(state, "technician", "create-work-order", { workOrderId, assetId: truck.id, description, expectedCostMinor: 300_000, currency: "XAF" });
  const created = (await readAs(state, "technician", `/v1/work-orders/${workOrderId}`)).body as { status: string; rowVersion: number };
  if (created.status !== "SUBMITTED") throw new Error(`the work order is ${created.status}, expected SUBMITTED`);
  await mustCommand(state, "admin", "reject-work-order", { workOrderId, reason: "Quote too high, ask a second garage" }, created.rowVersion);
  await nav("/maintenance/work-orders");
  await page.locator("[data-slot='data-table']").first().waitFor();
  await quiet();
  const row = page.locator(rows).filter({ hasText: description });
  await row.locator("button[aria-haspopup='dialog']").first().click();
  const sheet = page.getByRole("dialog").filter({ hasText: description }).first();
  const block = sheet.locator(`section[aria-label="${t("Demande rejetée", "Request rejected")}"]`);
  await block.waitFor({ timeout: 10_000 });
  const sheetText = (await sheet.innerText()).replace(/\s+/g, " ");
  log(`#776 sheet: "${sheetText.slice(0, 300)}"`);
  if (/refus/i.test(sheetText)) wrong.push(`#776: the sheet still says refused: "${sheetText.slice(0, 200)}"`);
  if (!sheetText.includes(t("Rejeté par", "Rejected by"))) wrong.push("#776: no Rejected by");
  await shot("work-order-rejected", { caption: "A rejected work order: Request rejected, Rejected by, Rejected on, same word as its status", highlight: sheet });
  await page.keyboard.press("Escape");

  // #780: the fuel form.
  await nav(`/assets/${truck.id}`);
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor();
  await quiet();
  const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
  await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
  await page.getByRole("dialog", { name: t("Toutes les actions", "All actions") }).getByRole("button", { name: new RegExp(t("Enregistrer un plein", "Log fuel")) }).click();
  const form = page.getByRole("dialog", { name: t("Enregistrer un plein", "Log fuel") });
  await form.getByRole("button", { name: t("Enregistrer le plein", "Save fuel"), exact: true }).waitFor();
  await form.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const photo = form.locator("[data-slot='kit-field']").filter({ hasText: t("Photo du reçu", "Receipt photo") }).last();
  await photo.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const photoBox = await photo.boundingBox();
  const footerBox = await form.locator("[data-slot='form-footer']").boundingBox();
  log(`#780 receipt photo box bottom ${photoBox === null ? "none" : photoBox.y + photoBox.height}; footer top ${footerBox?.y ?? "none"}`);
  if (photoBox === null || footerBox === null || photoBox.y + photoBox.height > footerBox.y + 0.5) {
    wrong.push("#780: the receipt photo box scrolled into view still runs under the footer");
  }
  // No highlight: the frame keeps the footer in view with the box.
  await shot("fuel-receipt", { caption: "Log fuel: the receipt photo box scrolled into view now ends above the sticky footer" });

  if (wrong.length > 0) throw new Error(wrong.join(" | "));
};

export default flow;
