import path from "node:path";
import type { DriveScript } from "../browser.js";

/** Every list with "Export to Excel" in its "…" menu; a role that has no such page is skipped. */
const LISTS = [
  "/assets/list",
  "/assets/documents",
  "/activities/list",
  "/activities/planning",
  "/finance/entries",
  "/finance/approve",
  "/finance/owed",
  "/finance/suppliers",
  "/stock/parts",
  "/stock/movements",
  "/stock/counts?status=APPROVED",
  "/stock/orders",
  "/stock/transfers",
];

/**
 * Downloads the real file of every list this person has (#884) into the
 * evidence folder, and says how many rows the screen showed.
 * `LISTS=/stock/parts,/assets/list` narrows it. Reads only.
 * Run: pnpm verify drive flow:list-export --role finance --lang fr
 */
const flow: DriveScript = async ({ page, t, nav, shot, quiet, log, evidenceDir }) => {
  for (const route of process.env.LISTS?.split(",") ?? LISTS) {
    await nav(route);
    await quiet();
    const menu = page.locator("[data-slot='list-actions']").first();
    if ((await menu.count()) === 0) {
      log(`${route}: no list menu`);
      continue;
    }
    const heads = await page.getByRole("columnheader").allInnerTexts();
    const rows = await page.locator("[data-slot='data-table'] tbody tr, [data-slot='data-table-row']").count();
    await shot(`list${route.replace(/\W+/g, "-")}`);
    await menu.click();
    const item = page.getByRole("menuitem", { name: t("Exporter vers Excel", "Export to Excel") });
    const offered = await item.waitFor({ timeout: 3000 }).then(() => true, () => false);
    if (!offered) {
      log(`${route}: ${rows} row(s), nothing to export`);
      await page.keyboard.press("Escape");
      continue;
    }
    const [download] = await Promise.all([page.waitForEvent("download"), item.click()]);
    const file = path.join(evidenceDir, download.suggestedFilename());
    await download.saveAs(file);
    log(`${route}: ${rows} row(s) on screen [${heads.map((head) => head.trim()).filter(Boolean).join(" | ")}] -> ${file}`);
  }
};

export default flow;
