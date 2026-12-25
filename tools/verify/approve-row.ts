import type { Locator, Page } from "playwright-core";

/**
 * Approves an entry from its row in the "To approve" list. An entry without a
 * receipt asks first, so the question is answered before the toast is awaited.
 */
export async function approveRow(
  page: Page,
  t: (fr: string, en: string) => string,
  entryNumber: string,
  within: Page | Locator = page,
): Promise<void> {
  const approve = t("Approuver l'écriture", "Approve entry");
  await within.getByRole("button", { name: `${approve} ${entryNumber}`, exact: true }).click();
  const done = page.getByText(t("Écriture approuvée", "Entry approved")).first();
  const question = page.getByRole("dialog").getByRole("button", { name: approve, exact: true });
  await done.or(question).first().waitFor();
  if (await question.isVisible()) await question.click();
  await done.waitFor();
}
