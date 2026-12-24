import type { Locator, Page } from "playwright-core";
import { openSidebar, type DriveScript } from "../browser.js";

/**
 * People keep dashboards of their own (#770 slice 2) under My dashboards: New
 * dashboard opens the editor; widgets are added, dragged by their handle to
 * another row (a row holds up to three), rows move with the keyboard, and
 * saving opens it on Home at its own address, still there after a reload.
 * Removing it takes it away again. Writes.
 * Run: pnpm verify drive flow:dashboard-builder --role director --lang en --reel
 */
async function drag(page: Page, from: Locator, to: Locator) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (a === null || b === null) throw new Error("drag: element not on screen");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 20 });
  await page.waitForTimeout(200);
  await page.mouse.up();
}

const flow: DriveScript = async ({ page, t, nav, shot, quiet, log }) => {
  const editor = page.getByRole("region", { name: t("Éditeur de tableau de bord", "Dashboard editor") });
  const name = `My week ${Date.now().toString(36).slice(-4)}`;
  const row = (n: number) => editor.locator(`[data-editor-row='${n}']`);
  const widgetsOf = (scope: Locator) =>
    scope.locator("[data-widget]").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-widget")));

  await nav("/dashboards");
  await page.getByRole("button", { name: t("Nouveau tableau", "New dashboard") }).click();
  await editor.waitFor();
  const add = editor.getByRole("button", { name: new RegExp(`^${t("Ajouter", "Add")} `) });
  await add.first().waitFor();
  for (let n = await add.count(); n > 0; n -= 1) await add.first().click();
  await quiet();
  const placed = await widgetsOf(editor);
  log(`widgets placed: ${placed.join(", ")}`);
  await shot("editor", { caption: "A new dashboard: every widget added, each with a handle to drag", highlight: editor });

  // A drag cancelled with Escape after crossing into another row puts everything back.
  const before = await widgetsOf(row(1));
  const handle = await row(2).getByRole("button", { name: new RegExp(`^${t("Déplacer", "Move")} (?!la ligne|row)`) }).first().boundingBox();
  const target = await row(1).boundingBox();
  if (handle === null || target === null) throw new Error("editor not on screen");
  await page.mouse.move(handle.x + 20, handle.y + 20);
  await page.mouse.down();
  await page.mouse.move(handle.x + 30, handle.y + 30, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 20 });
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await quiet();
  if ((await widgetsOf(row(1))).join() !== before.join()) throw new Error("a cancelled drag changed row 1");

  const [moved] = await widgetsOf(row(2));
  await drag(
    page,
    row(2).getByRole("button", { name: new RegExp(`^${t("Déplacer", "Move")} (?!la ligne|row)`) }).first(),
    row(1).locator("[data-widget]").first(),
  );
  await quiet();
  const first = await widgetsOf(row(1));
  log(`row 1 after dragging ${moved}: ${first.join(", ")}`);
  if (!first.includes(moved ?? "")) throw new Error(`dragging ${moved} onto row 1 did not move it`);
  await shot("dragged", { caption: "A widget dragged up beside another: a row holds up to three", highlight: row(1) });

  // The keyboard drags too: the last row moves up one place.
  const last = (await widgetsOf(editor)).at(-1);
  const rows = await editor.locator("[data-editor-row]").count();
  const lastHandle = editor.getByRole("button", { name: t(`Déplacer la ligne ${rows}`, `Move row ${rows}`) });
  await lastHandle.scrollIntoViewIfNeeded();
  await lastHandle.focus();
  // dnd-kit measures between keys: give each step a moment, as a person would.
  await page.keyboard.press("Space");
  await page.waitForTimeout(300);
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(400);
  await page.keyboard.press("Space");
  await quiet();
  if ((await widgetsOf(editor)).at(-1) === last) throw new Error("the keyboard did not move the last row up");

  await editor.getByLabel(t("Nom", "Name")).fill(name);
  await editor.getByRole("button", { name: t("Enregistrer le tableau", "Save dashboard") }).click();
  await editor.waitFor({ state: "detached" });
  await page.waitForURL((url) => url.pathname === "/" && (url.searchParams.get("dashboard") ?? "").length === 36);
  const title = page.getByRole("heading", { level: 1, name });
  await title.waitFor();
  await quiet();
  await shot("saved", { caption: "Saved to my account: it opens on Home under its own name" });

  await page.reload();
  await title.waitFor();
  await quiet();
  await shot("reloaded", { caption: "After a reload it is still there, read back from the server" });

  await page.getByRole("link", { name: t("Mes tableaux de bord", "My dashboards"), exact: true }).click();
  const item = page.locator("[data-slot='my-dashboards'] li").filter({ hasText: name });
  await item.waitFor();
  await item.getByRole("button", { name: t("Modifier", "Edit") }).click();
  await editor.waitFor();
  await editor.getByRole("button", { name: t("Supprimer le tableau", "Remove dashboard") }).click();
  await shot("remove-ask", { caption: "Removing asks first" });
  await page.getByRole("alert").getByRole("button", { name: t("Supprimer", "Remove"), exact: true }).click();
  await editor.waitFor({ state: "detached" });
  await quiet();
  if ((await item.count()) !== 0) throw new Error("the removed dashboard is still listed");
  await shot("removed", { caption: "Removed: it is gone from My dashboards" });
};

export default flow;
