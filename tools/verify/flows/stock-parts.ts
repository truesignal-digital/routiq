import { openSidebar, type DriveScript } from "../browser.js";
import { searchItems } from "../stock-items.js";

/**
 * Stock › Items and the item picker (#753). Precondition: the
 * seeded store. As the technician: "oil" keeps "Oil filter" in the list;
 * a name no item has, "Bonabéri trailer belt" and the time, offers "Create item",
 * which creates it and opens it beside the list; the new item is in the list. In
 * Receive items the item picker finds it by "bonaberi", and offers to create a name
 * it does not find; the new item's name in lower case without its accent is refused
 * with the translated message. Desktop or `--viewport 390x844`, fr or en.
 * Mutates the slot (one part a run); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:stock-parts --role technician --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, expectRefusal }) => {
  await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  await page.waitForURL(/\/stock\/parts$/);
  await quiet();
  await shot("parts-list", { caption: "Stock opens on Items: the search and the status above the list of items" });

  const listed = (name: string) =>
    page.getByRole("main").locator("tr, [data-slot='data-table-row']").filter({ hasText: name }).filter({ visible: true }).first();
  await listed("Air brake hose").waitFor();
  await searchItems(page, t, "oil");
  await listed("Air brake hose").waitFor({ state: "detached" });
  await listed("Oil filter").waitFor();
  await shot("search-oil", { caption: "Typing “oil” keeps “Oil filter”, by the start of its name", highlight: listed("Oil filter") });

  const name = `Bonabéri trailer belt ${new Date().toISOString().slice(11, 19).replaceAll(":", "")}`;
  const sameName = name.toLowerCase().replace("é", "e");
  await searchItems(page, t, name);
  const nothing = page.getByText(t(`Aucun article ne correspond à « ${name} ».`, `No item matches “${name}”.`));
  await nothing.waitFor();
  await shot("create-offer", { caption: "A name no item has: the list says so and offers to create it", highlight: nothing });

  await page.getByRole("main").getByRole("button", { name: t("Créer un article", "Create item"), exact: true }).click();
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

  await listed(name).waitFor();
  await shot("in-list", { caption: "The new item is in the list of items", highlight: listed(name) });

  // The picker inside a form searches the same way, and offers to create what it does not find.
  await page.getByRole("button", { name: t("Recevoir des articles", "Receive items"), exact: true }).filter({ visible: true }).first().click();
  const receive = page.getByRole("dialog", { name: t("Recevoir des articles", "Receive items") });
  await receive.waitFor();
  const picker = receive.getByLabel(t("Article", "Item"), { exact: false }).first();
  await picker.click();
  const other = page.getByRole("option", { name: /Air brake hose/ });
  await other.waitFor();
  await picker.pressSequentially("oil", { delay: 120 });
  await other.waitFor({ state: "detached" });
  await page.getByRole("option", { name: /Oil filter/ }).waitFor();
  await picker.fill("");
  await picker.pressSequentially("bonaberi", { delay: 80 });
  const found = page.getByRole("option", { name: new RegExp(name) });
  await found.waitFor();
  await shot("next-search", { caption: "In Receive items, “bonaberi” finds the new item without its accent", highlight: found });

  const search = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("bonaberi trail")}`);
  const items = (search.body as { items?: Array<{ name: string }> }).items ?? [];
  if (search.status !== 200 || !items.some((item) => item.name === name)) {
    throw new Error(`GET /v1/inventory-items?q=bonaberi trail → ${search.status}; "${name}" is not in it`);
  }
  log(`api cross-check: the search read finds "${name}"`);

  expectRefusal({ status: 409, url: /\/v1\/commands\/create-inventory-item$/ });
  await picker.fill("");
  await picker.pressSequentially("other filter", { delay: 40 });
  await page.getByRole("option", { name: t("Créer l'article « other filter »", "Create item “other filter”") }).click();
  const again = page.getByRole("dialog", { name: t("Créer un article", "Create item") });
  await again.getByLabel(t("Nom", "Name"), { exact: true }).fill(sameName);
  await again.getByRole("button", { name: t("Créer l'article", "Create the item"), exact: true }).click();
  const refusal = again.getByText(
    t(
      "Un article porte déjà ce nom. Choisissez-le dans la liste ou donnez un autre nom.",
      "An item with this name already exists. Pick it from the list or use another name.",
    ),
  );
  await refusal.waitFor();
  await shot("duplicate-refused", {
    caption: `“${sameName}” is refused: “${name}” already exists, whatever the case or accents`,
    highlight: refusal,
  });

  const all = await apiGet(`/v1/inventory-items?q=${encodeURIComponent(sameName)}`);
  const same = ((all.body as { items?: Array<{ name: string }> }).items ?? []).filter(
    (item) => item.name.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "") === sameName,
  );
  if (same.length !== 1 || same[0]?.name !== name) throw new Error(`expected one "${name}", the read has ${JSON.stringify(same)}`);
  log(`api cross-check: still exactly one item named ${name}`);
};

export default flow;
