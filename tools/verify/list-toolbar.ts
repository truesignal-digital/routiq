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

/** Opens the list's "…" menu, where the export and the column choices are. */
export async function openListActions(page: Page): Promise<Locator> {
  await page.locator("[data-slot='list-actions']").filter({ visible: true }).first().click();
  const menu = page.getByRole("menu").first();
  await menu.waitFor();
  return menu;
}
