import type { Page } from "playwright-core";

/** Money › Entries as a flow counts it: the rows a list shows against the rows the API returns. */

export interface ListedEntry {
  id: string;
  entryNumber: string;
  status: string;
  economicDate: string;
  amountMinor: number;
  counterpartyName: string | null;
  reversesEntryId: string | null;
  cancelledBy: { entryNumber: string; postingPeriodCode: string } | null;
}

// A row's last entry number is its own; one before it is the entry it cancels or is cancelled by.
const ENTRY_NUMBER = /[A-Z]{3}-\d{4}-\d{5}/g;

/** Every entry number the list shows, across its pages and "Load more". */
export async function listedEntryNumbers(page: Page, t: (fr: string, en: string) => string): Promise<string[]> {
  const table = page.locator("[data-slot='data-table']").first();
  await table.waitFor();
  const seen = new Set<string>();
  for (let guard = 0; guard < 50; guard += 1) {
    for (const text of await table.locator("tbody tr, [data-slot='data-table-row']").allTextContents()) {
      const own = text.match(ENTRY_NUMBER)?.at(-1);
      if (own !== undefined) seen.add(own);
    }
    const more = page.getByRole("button", { name: t("Charger plus", "Load more") });
    if ((await more.count()) > 0 && (await more.first().isEnabled())) {
      await more.first().click();
      await page.waitForTimeout(600);
      continue;
    }
    const next = page.getByRole("button", { name: t("Aller à la page suivante", "Go to next page") });
    if ((await next.count()) > 0 && (await next.first().isEnabled())) {
      await next.first().click();
      await page.waitForTimeout(400);
      continue;
    }
    break;
  }
  return [...seen];
}

/** Every entry the API lists for a query, following its keyset cursor. */
export async function apiEntries(apiGet: (route: string) => Promise<{ status: number; body: unknown }>, search: string): Promise<ListedEntry[]> {
  const all: ListedEntry[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams(search);
    if (cursor !== null) params.set("cursor", cursor);
    const read = await apiGet(`/v1/finance/entries?${params.toString()}`);
    if (read.status !== 200) throw new Error(`GET /v1/finance/entries?${params.toString()} → ${read.status}`);
    const body = read.body as { entries: ListedEntry[]; nextCursor: string | null };
    all.push(...body.entries);
    cursor = body.nextCursor;
  } while (cursor !== null);
  return all;
}
