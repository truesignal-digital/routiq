import { openSidebar, type DriveScript } from "../browser.js";

/**
 * Stock › Items and the item picker (#753). Precondition: Stock on for
 * transports-ngwa (`entitlement --enable-module INVENTORY --reason "test"`, features/settings.md)
 * and a part named "Filtre à huile", created with `create-inventory-item`
 * through `pnpm verify api`. As the technician: "fil" finds "Filtre à huile";
 * a name no item has offers "Create item", which creates it inline and opens
 * it beside the list; the new item is in the list and in the next search; a second
 * "filtre a huile" (other case, no accent) is refused with the translated
 * message. Desktop or `--viewport 390x844`, fr or en.
 * Mutates the slot (one part a run); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:stock-parts --role technician --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, expectRefusal }) => {
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  await page.waitForURL(/\/stock\/parts$/);
  await quiet();
  const list = page.locator("[data-slot='data-table'], table").first();
  await shot("parts-list", { caption: "Stock opens on Items: the item picker above the list of items" });

  const picker = page.getByLabel(t("Trouver ou ajouter un article", "Find or add an item"));
  await picker.click();
  await picker.pressSequentially("fil", { delay: 120 });
  const oilFilter = page.getByRole("option", { name: /Filtre à huile/ });
  await oilFilter.waitFor();
  await page.getByRole("option", { name: /Câble/ }).waitFor({ state: "detached" });
  await shot("search-fil", { caption: "Typing “fil” finds “Filtre à huile” by the start of its name", highlight: page.getByRole("listbox") });

  const name = `Courroie d'alternateur ${new Date().toISOString().slice(11, 19).replaceAll(":", "")}`;
  await picker.fill("");
  await picker.pressSequentially(name, { delay: 40 });
  const offer = page.getByRole("option", { name: t(`Créer l'article « ${name} »`, `Create item “${name}”`) });
  await offer.waitFor();
  await shot("create-offer", { caption: "A name no item has: the last line offers to create it", highlight: offer });

  await offer.click();
  const form = page.getByRole("dialog", { name: t("Créer un article", "Create item") });
  const nameField = form.getByLabel(t("Nom", "Name"), { exact: true });
  await nameField.waitFor();
  if ((await nameField.inputValue()) !== name) throw new Error(`the create form opened with "${await nameField.inputValue()}", not "${name}"`);
  await shot("create-form", { caption: "The create form opens over the page with the typed name filled in", highlight: form });

  await form.getByRole("button", { name: t("Créer l'article", "Create the item"), exact: true }).click();
  await form.waitFor({ state: "detached" });
  const opened = page.getByRole("dialog", { name, exact: true });
  await opened.locator("[data-slot='item-panel']").waitFor();
  await quiet();
  await shot("created-opened", { caption: "The new item opens beside the list, ready to receive or count", highlight: opened });
  await page.keyboard.press("Escape");
  await opened.waitFor({ state: "detached" });

  await list.getByText(name, { exact: true }).first().waitFor();
  await shot("in-list", { caption: "The new item is in the list of items", highlight: list.getByText(name, { exact: true }).first() });

  await picker.fill("");
  await picker.pressSequentially("courroie", { delay: 80 });
  const found = page.getByRole("option", { name: new RegExp(name) });
  await found.waitFor();
  await shot("next-search", { caption: "The next search finds the new item", highlight: found });
  await page.keyboard.press("Escape");

  const search = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("courroie d'alt")}`);
  const items = (search.body as { items?: Array<{ name: string }> }).items ?? [];
  if (search.status !== 200 || !items.some((item) => item.name === name)) {
    throw new Error(`GET /v1/inventory-items?q=courroie d'alt → ${search.status}; "${name}" is not in it`);
  }
  log(`api cross-check: the search read finds "${name}"`);

  expectRefusal({ status: 409, url: /\/v1\/commands\/create-inventory-item$/ });
  await picker.fill("");
  await picker.pressSequentially("autre filtre", { delay: 40 });
  await page.getByRole("option", { name: t("Créer l'article « autre filtre »", "Create item “autre filtre”") }).click();
  const again = page.getByRole("dialog", { name: t("Créer un article", "Create item") });
  await again.getByLabel(t("Nom", "Name"), { exact: true }).fill("filtre a huile");
  await again.getByRole("button", { name: t("Créer l'article", "Create the item"), exact: true }).click();
  const refusal = again.getByText(
    t(
      "Un article porte déjà ce nom. Choisissez-le dans la liste ou donnez un autre nom.",
      "An item with this name already exists. Pick it from the list or use another name.",
    ),
  );
  await refusal.waitFor();
  await shot("duplicate-refused", {
    caption: "“filtre a huile” is refused: an item with this name already exists, whatever the case or accents",
    highlight: refusal,
  });

  const all = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("filtre a huile")}`);
  const filters = ((all.body as { items?: Array<{ name: string }> }).items ?? []).filter(
    (item) => item.name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "") === "filtre a huile",
  );
  if (filters.length !== 1) throw new Error(`expected one "Filtre à huile", the read has ${filters.length}`);
  log("api cross-check: still exactly one item named Filtre à huile");
};

export default flow;
