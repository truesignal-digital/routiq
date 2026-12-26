import type { Page } from "playwright-core";
import { openListRow } from "./list-row.js";
import { searchList } from "./list-toolbar.js";

type Say = (fr: string, en: string) => string;

/** Searches Stock › Items for the start of a name or of one of its words. */
export async function searchItems(page: Page, t: Say, typed: string): Promise<void> {
  await searchList(page, t("Nom de l'article…", "Item name…"), typed);
}

/** Finds an item on Stock › Items by what is typed, and opens it beside the list. */
export async function openItem(page: Page, t: Say, typed: string, name: string): Promise<void> {
  await searchItems(page, t, typed);
  await openListRow(page, name);
}
