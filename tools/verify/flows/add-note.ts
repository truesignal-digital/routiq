import { openSidebar, type DriveScript } from "../browser.js";
import { openListRow } from "../list-row.js";

/**
 * VH003 → All actions → Add note: an empty submit sends nothing, says so under
 * the field and puts the cursor there, then the note is added and read back
 * from the vehicle's history. Desktop or phone (--viewport 390x844).
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:add-note --role manager --lang en
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
  await openListRow(page, "VH003");
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor();
  const assetId = /\/assets\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await quiet();

  const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
  await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
  await page
    .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
    .getByRole("button", { name: new RegExp(t("Ajouter une note", "Add note")) })
    .click();
  const form = page.getByRole("dialog", { name: t("Ajouter une note", "Add note") });
  const submit = form.getByRole("button", { name: t("Ajouter la note", "Add the note"), exact: true });
  await submit.waitFor();
  await shot("note-open", { caption: "Add note opens on the vehicle, pinned to VH003", highlight: form });

  await submit.click();
  const field = form.getByLabel("Note", { exact: true });
  await page
    .waitForFunction(() => document.activeElement?.getAttribute("name") === "body", undefined, { timeout: 2000 })
    .catch(() => {
      throw new Error("an empty submit did not put the cursor in the Note field");
    });
  await form.getByText(t("Ce champ est obligatoire.", "This field is required."), { exact: true }).waitFor();
  await shot("note-empty-submit", {
    caption: "An empty submit sends nothing: the field says what is missing and has the cursor",
    highlight: field,
  });
  const body = `Spare wheel missing at handover (${new Date().toISOString().slice(11, 19)})`;
  await field.fill(body);
  await shot("note-filled", { caption: "The note is typed", highlight: field });

  await submit.click();
  await form.waitFor({ state: "detached" });
  await quiet();
  await shot("note-added", { caption: "The panel closed and the toast confirms the note was added" });

  const { status, body: history } = await apiGet(`/v1/assets/${assetId}/history`);
  if (status !== 200 || !JSON.stringify(history).includes(body)) {
    throw new Error(`GET /v1/assets/${assetId}/history → ${status}; the note "${body}" is not in it`);
  }
  log(`api cross-check: VH003 history holds the note "${body}"`);
};

export default flow;
