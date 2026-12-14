/**
 * Picture preview (#748): a receipt picture opens in a dialog from the full
 * entry page and from the vehicle's Money panel. Escape closes only the
 * preview and gives focus back to the row.
 *
 * Arrange first (uploads receipt.png to a VH003 entry):
 *   pnpm verify drive flow:attach-receipt --role manager --lang en
 * Run: pnpm verify drive flow:picture-preview --role finance --lang en
 *      pnpm verify drive flow:picture-preview --role finance --lang en --viewport 390x844
 */
import type { Locator, Page } from "playwright-core";
import type { DriveScript } from "../browser.js";

interface EntryListBody {
  entries: { id: string; entryNumber: string; evidence?: { state: string } }[];
}
interface EntryDetailBody {
  entryNumber: string;
  evidenceFiles: { originalFileName: string | null; mimeType: string }[];
}

async function waitForPicture(dialog: Locator): Promise<{ src: string; naturalWidth: number }> {
  const img = dialog.locator("img");
  await img.waitFor({ state: "visible", timeout: 15_000 });
  await img.evaluate((el: HTMLImageElement) =>
    el.complete && el.naturalWidth > 0 ? undefined : new Promise((resolve) => el.addEventListener("load", resolve, { once: true })),
  );
  return img.evaluate((el: HTMLImageElement) => ({ src: el.src, naturalWidth: el.naturalWidth }));
}

async function activeLabel(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null);
}

const script: DriveScript = async ({ page, nav, shot, quiet, t, log, apiGet, state }) => {
  const fileName = "receipt.png";
  const viewLabel = t(`Voir ${fileName}`, `View ${fileName}`);
  const storageHost = new URL(state.urls.storage).host;

  const assets = (await apiGet("/v1/assets?search=VH003")).body as { items?: { id: string; assetCode: string }[] };
  const vehicle = assets.items?.find((a) => a.assetCode === "VH003");
  if (vehicle === undefined) throw new Error("GET /v1/assets?search=VH003 found no VH003");

  const list = (await apiGet(`/v1/finance/entries?assetId=${vehicle.id}&limit=100`)).body as EntryListBody;
  let entry: { id: string; entryNumber: string } | undefined;
  for (const candidate of list.entries.filter((e) => e.evidence?.state === "SUPPLIED")) {
    const detail = (await apiGet(`/v1/finance/entries/${candidate.id}`)).body as EntryDetailBody;
    if (detail.evidenceFiles.some((f) => f.originalFileName === fileName && f.mimeType === "image/png")) {
      entry = candidate;
      break;
    }
  }
  if (entry === undefined) throw new Error(`no VH003 entry holds ${fileName}; run flow:attach-receipt first`);
  log(`entry ${entry.entryNumber} (${entry.id}) holds ${fileName}`);

  // Full entry page: the picture opens from the evidence row.
  await nav(`/finance/entries/${entry.id}`);
  await quiet();
  // The files sit on the entry's Receipt tab.
  await page.getByRole("tab", { name: t("Reçu", "Receipt") }).click();
  const trigger = page.getByRole("button", { name: viewLabel, exact: true });
  await trigger.waitFor({ state: "visible", timeout: 15_000 });
  const row = page.locator("li").filter({ has: trigger });
  // The modal hides the page from the accessibility tree, so the row's own download is checked outside it.
  const rowDownload = row.getByRole("button", { name: t("Ouvrir le fichier", "Open the file"), exact: true });
  if ((await rowDownload.count()) !== 1) throw new Error("the evidence row has no download button");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: fileName, exact: true });
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  const picture = await waitForPicture(dialog);
  if (picture.naturalWidth <= 0) throw new Error(`picture did not load: naturalWidth ${picture.naturalWidth}`);
  const srcHost = new URL(picture.src).host;
  if (srcHost !== storageHost) throw new Error(`picture src host is ${srcHost}, expected the slot storage ${storageHost}`);
  const dialogDownload = dialog.getByRole("button", { name: t("Télécharger", "Download"), exact: true });
  if ((await dialogDownload.count()) !== 1) throw new Error("the preview dialog has no Download button");
  log(`entry page: dialog "${fileName}", naturalWidth ${picture.naturalWidth}, src host ${srcHost}, Download in dialog, download stays in row`);
  await shot("picture-preview-entry-page", {
    caption: "On the full entry, View receipt.png opens the picture in a dialog with a Download button",
    highlight: dialog,
  });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden", timeout: 5_000 });
  if ((await rowDownload.count()) !== 1) throw new Error("the evidence row lost its download button after the preview");

  // Money panel: Escape closes only the preview, the entry panel stays.
  await nav(`/assets/${vehicle.id}/money?panel=entry:${entry.id}`);
  await quiet();
  const panelTrigger = page.getByRole("button", { name: viewLabel, exact: true });
  await panelTrigger.waitFor({ state: "visible", timeout: 15_000 });
  const panel = page.getByText(entry.entryNumber).first();
  await panel.waitFor({ state: "visible", timeout: 10_000 });
  await panelTrigger.click();
  const panelDialog = page.getByRole("dialog", { name: fileName, exact: true });
  await panelDialog.waitFor({ state: "visible", timeout: 10_000 });
  const panelPicture = await waitForPicture(panelDialog);
  if (panelPicture.naturalWidth <= 0) throw new Error("picture did not load in the Money panel preview");
  // The dialog scales in; measure once its open transition has finished.
  await panelDialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = await panelDialog.boundingBox();
  if (box === null) throw new Error("preview dialog has no box");
  const viewport = page.viewportSize();
  if (viewport !== null && viewport.width < 640) {
    if (box.width < 390 || box.height < 800) throw new Error(`at ${viewport.width}px the preview is ${box.width}x${box.height}, expected at least 390x800`);
  }
  log(`money panel: preview box ${Math.round(box.width)}x${Math.round(box.height)} at viewport ${viewport?.width ?? "?"}x${viewport?.height ?? "?"}`);
  await shot("picture-preview-money-panel", {
    caption: "From the VH003 Money panel the same receipt opens in the preview",
    highlight: panelDialog,
  });

  await page.keyboard.press("Escape");
  await panelDialog.waitFor({ state: "hidden", timeout: 5_000 });
  if (!(await panelTrigger.isVisible())) throw new Error("Escape closed the entry panel too: the receipt row is gone");
  if (!(await panel.isVisible())) throw new Error(`Escape closed the entry panel too: ${entry.entryNumber} is no longer shown`);
  const focused = await activeLabel(page);
  if (focused !== viewLabel) throw new Error(`after Escape focus is on "${focused ?? "nothing"}", expected "${viewLabel}"`);
  if (!page.url().includes(`panel=entry`)) throw new Error(`after Escape the panel query is gone: ${page.url()}`);
  log(`after one Escape: preview hidden, entry panel still open, focus on "${focused}"`);
  await shot("picture-preview-escape", {
    caption: "One Escape closes only the preview: the entry panel stays and focus returns to the receipt row",
    highlight: panelTrigger,
  });
};

export default script;
