import type { Locator, Page } from "playwright-core";

type Say = (fr: string, en: string) => string;

/** An entry's row in the "To approve" list. The list names it in words, so the row is found by its decision button. */
export function approvalRow(page: Page, t: Say, entryNumber: string): Locator {
  return page
    .getByRole("main")
    .locator("tr, [data-slot='data-table-row']")
    .filter({ has: page.getByRole("button", { name: `${t("Approuver l'écriture", "Approve entry")} ${entryNumber}`, exact: true }) })
    .filter({ visible: true })
    .first();
}

/**
 * Approves an entry from its row in the "To approve" list. An entry without a
 * receipt asks first, so the question is answered before the toast is awaited.
 */
export async function approveRow(page: Page, t: Say, entryNumber: string, within: Page | Locator = page): Promise<void> {
  const approve = t("Approuver l'écriture", "Approve entry");
  await within.getByRole("button", { name: `${approve} ${entryNumber}`, exact: true }).click();
  const done = page.getByText(t("Écriture approuvée", "Entry approved")).first();
  const question = page.getByRole("dialog").getByRole("button", { name: approve, exact: true });
  await done.or(question).first().waitFor();
  if (await question.isVisible()) await question.click();
  await done.waitFor();
}
