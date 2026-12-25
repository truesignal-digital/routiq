import type { Locator, Page } from "playwright-core";

/**
 * A record's row in the list on screen, found by its number. On a computer the
 * number is the row's button; on a phone the row is named in words (what was
 * paid for, the route, the supplier) and the number sits under them.
 */
export function listRow(page: Page, number: string): Locator {
  return page
    .getByRole("main")
    .locator("tr, [data-slot='data-table-row']")
    .filter({ hasText: number })
    .filter({ visible: true })
    .first();
}

/** Opens a record from its list row, as a tap on the row's name does. */
export async function openListRow(page: Page, number: string): Promise<void> {
  await listRow(page, number).getByRole("button").first().click();
}

/** The side panel of the record with this number. The panel is titled in words; its number is one of its lines. */
export function recordPanel(page: Page, number: string): Locator {
  return page.getByRole("dialog").filter({ has: page.getByRole("heading") }).filter({ hasText: number }).first();
}

/** Waits for a record's own page. The page is titled in words; its number stands in the facts under the title. */
export async function waitForRecordPage(page: Page, number: string): Promise<void> {
  await page.locator("[data-slot='record-header']").filter({ hasText: number }).filter({ visible: true }).first().waitFor();
}
