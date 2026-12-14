import type { Locator, Page } from "playwright-core";
import { openSidebar, type DriveScript } from "../browser.js";

/**
 * People build their own dashboards (#770 slice 2): Edit dashboard opens the
 * editor on the dashboard shown; a widget drags by its handle to another row
 * (a row holds up to three), a row drags by its handle or moves with the
 * keyboard, widgets come off and go back on, and saving keeps it on the
 * person's account, offered in the switcher after the ready-made ones and
 * still there after a reload. Removing it takes it away again. Writes.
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

const flow: DriveScript = async ({ page, t, shot, quiet, log }) => {
  const switcher = page.getByRole("radiogroup", { name: t("Tableau de bord affiché", "Dashboard shown") });
  const overview = page.locator("[data-slot='dashboard-overview']");
  const editor = page.getByRole("region", { name: t("Éditeur de tableau de bord", "Dashboard editor") });
  const name = "My week";

  await (await openSidebar(page)).getByRole("link", { name: t("Tableau de bord", "Dashboard"), exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await switcher.waitFor();
  await quiet();

  await page.getByRole("button", { name: t("Modifier le tableau", "Edit dashboard") }).click();
  await editor.waitFor();
  await shot("editor", {
    caption: "Edit dashboard opens the editor on Company: its rows and widgets, each with a handle to drag",
    highlight: editor,
  });

  const row = (n: number) => editor.locator(`[data-editor-row='${n}']`);
  const widgetsOf = (n: number) => row(n).locator("[data-widget]").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-widget")));

  // A drag cancelled with Escape after crossing into another row puts everything back.
  const firstBefore = await widgetsOf(1);
  const branchHandle = await editor.getByRole("button", { name: t("Déplacer Bénéfice par agence", "Move Profit by branch") }).boundingBox();
  const firstRowBox = await row(1).boundingBox();
  if (branchHandle === null || firstRowBox === null) throw new Error("editor not on screen");
  await page.mouse.move(branchHandle.x + 20, branchHandle.y + 20);
  await page.mouse.down();
  await page.mouse.move(branchHandle.x + 30, branchHandle.y + 30, { steps: 4 });
  await page.mouse.move(firstRowBox.x + firstRowBox.width / 2, firstRowBox.y + firstRowBox.height / 2, { steps: 20 });
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await quiet();
  if ((await widgetsOf(1)).join() !== firstBefore.join()) throw new Error("a cancelled drag left Profit by branch in row 1");
  log("cancelled drag: row 1 unchanged");
  await drag(
    page,
    editor.getByRole("button", { name: t("Déplacer À faire", "Move To do") }),
    row(1).locator("[data-widget='summary']"),
  );
  await quiet();
  const firstRow = await row(1).locator("[data-widget]").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-widget")));
  log(`row 1 after the drag: ${firstRow.join(", ")}`);
  if (!firstRow.includes("todo")) throw new Error("dragging To do onto row 1 did not move it");
  await shot("dragged", { caption: "To do dragged up beside the summary: the row now holds two widgets", highlight: row(1) });

  await row(1).getByRole("radio", { name: t("Deux moitiés", "Two halves") }).click();
  await editor.getByRole("button", { name: t("Retirer Bénéfice par agence du tableau", "Take Profit by branch off the dashboard") }).click();

  // The keyboard drags too: the last row moves up one place.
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
  const order = await editor.locator("[data-editor-row] [data-widget]").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-widget")));
  log(`after the keyboard move: ${order.join(", ")}`);
  if (order.at(-1) !== "vehicles") throw new Error("the keyboard did not move the last row up");

  const nameField = editor.getByLabel(t("Nom", "Name"));
  await nameField.fill(name);
  await shot("arranged", {
    caption: "Two halves on the first row, Profit by branch taken off (it waits below to come back), a row moved with the keyboard, and a name",
  });

  await editor.getByRole("button", { name: t("Enregistrer le tableau", "Save dashboard") }).click();
  await editor.waitFor({ state: "detached" });
  await page.waitForURL((url) => (url.searchParams.get("dashboard") ?? "").length === 36);
  await quiet();
  const id = await overview.getAttribute("data-dashboard");
  if ((await switcher.getByRole("radio", { name }).getAttribute("aria-checked")) !== "true") {
    throw new Error("the saved dashboard is not the one shown");
  }
  if ((await page.locator("[data-slot='dashboard-branches-card']").count()) !== 0) throw new Error("Profit by branch is still shown");
  const shown = await page.locator("[data-widget], [data-slot='overview-summary'], [data-slot='dashboard-why'], [data-slot='dashboard-vehicles-card']").count();
  log(`widgets shown: ${shown}`);
  await shot("saved", { caption: "Saved to my account: My week joins the switcher after Company, Money and Fleet, and opens", highlight: switcher });

  await page.reload();
  await switcher.waitFor();
  await quiet();
  if ((await overview.getAttribute("data-dashboard")) !== id) throw new Error("the dashboard did not survive a reload");
  await shot("reloaded", { caption: "After a reload it is still there, read back from the server" });

  await page.getByRole("button", { name: t("Modifier le tableau", "Edit dashboard") }).click();
  await editor.waitFor();
  await editor.getByRole("button", { name: t("Supprimer le tableau", "Remove dashboard") }).click();
  await shot("remove-ask", { caption: "Removing asks first" });
  await page.getByRole("alert").getByRole("button", { name: t("Supprimer", "Remove"), exact: true }).click();
  await editor.waitFor({ state: "detached" });
  await page.waitForURL((url) => !url.searchParams.has("dashboard"));
  await quiet();
  if ((await switcher.getByRole("radio", { name }).count()) !== 0) throw new Error("the removed dashboard is still offered");
  await shot("removed", { caption: "Removed: back on Company, and My week is gone from the switcher" });
};

export default flow;
