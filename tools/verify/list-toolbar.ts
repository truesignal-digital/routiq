import type { Locator, Page } from "playwright-core";

type Say = (fr: string, en: string) => string;

/** Opens the list's Filters (a small window on a computer, a sheet on a phone) and returns it. */
export async function openListFilters(page: Page, t: Say): Promise<Locator> {
  const filters = page.locator("[data-slot='data-table-filters']").filter({ visible: true });
  if ((await filters.count()) === 0) {
    await page
      .getByRole("button", { name: new RegExp(`^${t("Filtres", "Filters")}`) })
      .filter({ visible: true })
      .first()
      .click();
  }
  await filters.first().waitFor();
  return filters.first();
}

/** Types in the list's search box, in place of what it held, and waits until the list is asked for it. */
export async function searchList(page: Page, box: string, text: string): Promise<void> {
  const search = page.getByRole("searchbox", { name: box, exact: true }).filter({ visible: true }).first();
  await search.fill("");
  await search.pressSequentially(text, { delay: 80 });
  await page.waitForURL((url) => url.searchParams.get("q") === text);
}

/** Picks one value of a list filter: in the toolbar on a computer, in the Filters sheet on a phone. */
export async function pickListFilter(page: Page, t: Say, filter: string, value: string): Promise<void> {
  const inToolbar = page.locator("[data-slot='data-table-toolbar']").getByRole("combobox", { name: filter, exact: true }).filter({ visible: true });
  const folded = (await inToolbar.count()) === 0;
  const control = folded ? (await openListFilters(page, t)).getByRole("combobox", { name: filter, exact: true }) : inToolbar.first();
  await control.click();
  await page.getByRole("option", { name: value, exact: true }).click();
  const done = page.getByRole("button", { name: t("Voir les résultats", "Show results"), exact: true });
  if (folded && (await done.isVisible())) {
    await done.click();
    await done.waitFor({ state: "hidden" });
  }
}

/** Opens the list's "…" menu, where the export and the column choices are. */
export async function openListActions(page: Page): Promise<Locator> {
  await page.locator("[data-slot='list-actions']").filter({ visible: true }).first().click();
  const menu = page.getByRole("menu").first();
  await menu.waitFor();
  return menu;
}
