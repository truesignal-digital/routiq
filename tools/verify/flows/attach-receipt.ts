import type { Page } from "playwright-core";
import { openSidebar, type DriveScript } from "../browser.js";

/**
 * Upload through object storage: VH003 → To do → "Attach receipt" on an entry
 * without proof → upload a PNG → the entry's evidence reads back as supplied.
 * Exercises presign → browser PUT to storage → finalize. Mutates the slot.
 * Run: pnpm verify drive flow:attach-receipt --role manager --lang en
 */
// A plain made-up till receipt, drawn in a scratch page so the attached picture reads as a receipt.
const receiptImage = async (page: Page) => {
  const scratch = await page.context().newPage();
  await scratch.setViewportSize({ width: 600, height: 800 });
  await scratch.setContent(`<!doctype html><body style="margin:0;background:#fff">
    <div id="r" style="width:320px;padding:28px 24px;font:16px/1.6 Arial,sans-serif;color:#111;background:#fff">
      <div style="font-size:22px;font-weight:bold;text-align:center">RECEIPT</div>
      <div style="text-align:center">Fuel station</div>
      <div style="text-align:center;margin-bottom:14px">14/12/2026 08:42</div>
      <div style="display:flex;justify-content:space-between"><span>Diesel 45 L</span><span>29 250</span></div>
      <div style="display:flex;justify-content:space-between"><span>Pump 3</span><span></span></div>
      <hr style="border:0;border-top:1px dashed #555;margin:12px 0">
      <div style="display:flex;justify-content:space-between;font-weight:bold;font-size:20px"><span>TOTAL</span><span>29 250 FCFA</span></div>
      <div style="text-align:center;margin-top:16px">Thank you</div>
    </div></body>`);
  const png = await scratch.locator("#r").screenshot({ type: "png" });
  await scratch.close();
  return png;
};

const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
  await page.getByRole("button", { name: /VH003/ }).first().click();
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor();
  await quiet();

  const missing = await apiGet("/v1/finance/entries?evidence=MISSING");
  const before = (missing.body as { entries?: Array<{ id: string; entryNumber: string }> }).entries ?? [];
  // The first view holds three to-dos; the missing receipts are one row, on the most urgent entry.
  const all = page.getByRole("button", { name: new RegExp(`^${t("Voir les", "See all")} \\d+`) });
  if ((await all.count()) > 0) await all.click();
  const attachLabel = t("Joindre un reçu", "Attach receipt");
  let entry: { id: string; entryNumber: string } | undefined;
  let attach = page.getByRole("button", { name: attachLabel }).first();
  for (const candidate of before) {
    // The innermost element holding both the entry number and an Attach button is that entry's to-do item.
    const item = page.locator("li, div").filter({ hasText: candidate.entryNumber }).filter({ has: page.getByRole("button", { name: attachLabel }) }).last();
    if ((await item.count()) > 0) {
      entry = candidate;
      attach = item.getByRole("button", { name: attachLabel });
      break;
    }
  }
  if (entry === undefined) throw new Error("no To do item offers Attach receipt for an entry from GET /v1/finance/entries?evidence=MISSING");
  log(`attaching a receipt to ${entry.entryNumber}`);

  const receipt = await receiptImage(page);
  await attach.click();
  const dialog = page.getByRole("dialog", { name: t("Joindre un reçu", "Attach receipt") });
  await dialog.waitFor();
  await dialog.getByLabel(t("Déposez les fichiers ici ou cliquez pour choisir", "Drop files here or click to choose")).setInputFiles({
    name: "receipt.png",
    mimeType: "image/png",
    buffer: receipt,
  });
  await shot("receipt-chosen", { caption: "A receipt image is chosen for the entry" });
  await dialog.getByRole("button", { name: t("Joindre le reçu", "Attach the receipt"), exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 20_000 });
  await quiet();
  await shot("receipt-attached", { caption: "The receipt is uploaded and the entry shows its evidence as supplied" });

  const after = await apiGet(`/v1/finance/entries/${entry.id}`);
  const evidence = (after.body as { evidence?: { state?: string; artifactCount?: number } }).evidence;
  if (evidence?.state === "NOT_SUPPLIED" || (evidence?.artifactCount ?? 0) < 1) throw new Error(`evidence after upload: ${JSON.stringify(evidence)}`);
  log(`api cross-check: ${entry.entryNumber} evidence ${evidence?.state ?? "?"}, ${evidence?.artifactCount ?? 0} file(s)`);
};

export default flow;
