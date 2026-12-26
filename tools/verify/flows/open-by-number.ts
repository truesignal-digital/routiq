/**
 * Opens a vehicle by typing what is written on it, for when its QR code does
 * not scan (#768): its code in small letters, its plate without the spaces, and
 * the start of a code, which must open nothing. On a phone the vehicle's
 * actions come before its To do.
 * Run: pnpm verify drive flow:open-by-number --role technician --lang en --viewport 390x844
 */
import type { Locator } from "playwright-core";
import type { DriveScript } from "../browser.js";

const script: DriveScript = async ({ page, nav, quiet, shot, t, log, apiGet }) => {
  const list = (await apiGet("/v1/assets")).body as { items: { id: string; assetCode: string; registrationNumber: string | null }[] };
  const vehicle = list.items.find((row) => /[\s-]/.test(row.registrationNumber ?? ""));
  if (vehicle === undefined) throw new Error("GET /v1/assets lists no vehicle whose plate has a space or a dash");
  const plate = vehicle.registrationNumber ?? "";

  const field = page.getByLabel(t("Ouvrir un camion par son code ou sa plaque", "Open a truck by its code or plate"), { exact: true });
  const open = page.getByRole("button", { name: t("Ouvrir", "Open"), exact: true });
  const opens = async (typed: string) => {
    await nav("/assets");
    await field.fill(typed);
    await open.click();
    await page.waitForURL((url) => url.pathname === `/assets/${vehicle.id}`, { timeout: 30_000 });
    await page.getByRole("heading", { level: 1, name: vehicle.assetCode }).waitFor({ timeout: 30_000 });
    await quiet();
    log(`"${typed}" opened ${vehicle.assetCode}`);
  };

  await nav("/assets");
  await field.waitFor({ timeout: 30_000 });
  await quiet();
  await shot("type-the-number", { caption: "The code does not scan: type what is written on the truck", highlight: field });

  const start = vehicle.assetCode.slice(0, -1);
  await field.fill(start);
  await open.click();
  const none = page.getByText(t(`Aucun camion «\u202f${start}\u202f» dans vos agences.`, `No truck “${start}” in your branches.`));
  await none.waitFor({ timeout: 30_000 });
  await quiet();
  log(`"${start}", the start of a code, opened nothing`);
  await shot("not-found", { caption: "Half a code opens nothing, so nobody lands on the wrong truck", highlight: none });

  await opens(vehicle.assetCode.toLowerCase());
  const phone = (page.viewportSize()?.width ?? 0) < 768;
  const actions = page.getByRole("toolbar", { name: t("Actions rapides", "Quick actions") });
  if (phone) {
    const top = async (locator: Locator) => {
      const box = await locator.boundingBox();
      if (box === null) throw new Error("the actions or the To do are not on the page");
      return box.y;
    };
    const todo = page.getByText(new RegExp(`^${t("À faire", "To do")}\\s*\\d*$`)).first();
    if ((await top(actions)) > (await top(todo))) throw new Error("the To do comes before the actions");
  }
  await shot("opened-by-code", phone ? { caption: "The truck opens, with its actions before its To do", highlight: actions } : { caption: "The truck opens" });

  await opens(plate.replace(/[\s-]/g, "").toLowerCase());
  await shot("opened-by-plate", { caption: `The plate works too, typed without spaces: ${plate}` });

  // On a computer the list has its own search box instead.
  if (!phone) return;
  await nav("/assets/list");
  await quiet();
  await shot("list", { caption: "The same field stands above the list" });
};

export default script;
