import type { Locator, Page } from "playwright-core";
import { francs } from "./arrange.js";

type T = (fr: string, en: string) => string;

/** The money cards and the expense form as a flow reads and fills them. */

/** "2026-11" as the app names it: "November 2026", "novembre 2026". */
export const monthInWords = (periodCode: string, locale: string): string =>
  new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${periodCode}-01T00:00:00Z`));

export type MoneyRange = "month" | "last-month" | "12-months";

const RANGE_WORDS: Record<MoneyRange, readonly [string, string]> = {
  month: ["Ce mois", "This month"],
  "last-month": ["Le mois dernier", "Last month"],
  "12-months": ["12 mois", "12 months"],
};

export async function chooseRange(page: Page, t: T, range: MoneyRange): Promise<void> {
  const chip = page.getByRole("tab", { name: t(...RANGE_WORDS[range]), exact: true });
  await chip.click();
  await page.waitForURL((url) => url.searchParams.get("range") === (range === "month" ? null : range));
  // The address changes before the page does: the figures are still the old period's until the choice shows.
  await chip.and(page.locator("[aria-selected='true']")).waitFor();
}

/** Below zero for the word loss: a loss is never written with a minus sign. */
export const signedFrancs = (text: string): number => {
  const value = francs(text);
  return /Loss|Perte/.test(text) ? -Math.abs(value) : value;
};

export interface ResultFigures {
  resultMinor: number;
  revenueMinor: number;
  expenseMinor: number;
}

/**
 * What the Result card says; zeros while the period has nothing counted. Where
 * the reader sees costs only, the figure is the expenses, and revenue is read
 * when the card names it.
 */
export async function readResult(page: Page, t: T): Promise<ResultFigures> {
  const card = page.locator("[data-slot='money-result']");
  const amount = card.locator("[data-slot='money-result-amount']");
  const nothing = card.getByText(t("Rien de compté sur cette période.", "Nothing counted in this period."), { exact: true });
  await amount.or(nothing).first().waitFor();
  if ((await amount.count()) === 0) return { resultMinor: 0, revenueMinor: 0, expenseMinor: 0 };
  const both = card.getByText(new RegExp(`^${t("Recettes", "Revenue")} .+ − `));
  if ((await both.count()) === 0) {
    const revenue = card.getByText(new RegExp(`^${t("Recettes", "Revenue")} `));
    return {
      resultMinor: 0,
      revenueMinor: (await revenue.count()) === 0 ? 0 : francs(await revenue.first().innerText()),
      expenseMinor: francs(await amount.innerText()),
    };
  }
  const parts = (await both.innerText()).split(" − ");
  if (parts.length !== 2) throw new Error(`the Result card reads "${parts.join(" − ")}"`);
  return {
    resultMinor: signedFrancs((await amount.locator("xpath=..").innerText()).replace(/\s+/g, " ")),
    revenueMinor: francs(parts[0] ?? ""),
    expenseMinor: francs(parts[1] ?? ""),
  };
}

/** Fills the open Record an entry form with an expense and sends it, then closes what it says next. */
export async function fillExpense(
  page: Page,
  t: T,
  { category, amount, description }: { category: readonly [string, string]; amount: number; description: string },
): Promise<Locator> {
  // Money calls the form by both kinds of entry; Action keeps the sentence the person tapped.
  const form = page.getByRole("dialog", {
    name: new RegExp(`^(${t("Saisir une écriture|Saisir une dépense|Nous avons payé quelque chose", "Record an entry|Record expense|We paid for something")})$`),
  });
  await form.waitFor();
  // Only someone who works in several branches is asked which one pays.
  const branch = form.getByText("Douala", { exact: true });
  if ((await branch.count()) > 0) await branch.click();
  await form.getByRole("combobox", { name: t("Pour quoi", "What for") }).click();
  await page.getByRole("option", { name: t(...category), exact: true }).click();
  await form.getByLabel(t("Montant", "Amount")).fill(String(amount));
  await form.getByText(t("Plus de détails (facultatif)", "More details (optional)")).click();
  await form.getByRole("textbox", { name: "Description" }).fill(description);
  return form;
}

/** Sends the form; when somebody acts next, or the receipt is missing, reads that message and closes it. */
export async function sendExpense(page: Page, t: T): Promise<string | undefined> {
  await page.getByRole("button", { name: t("Enregistrer la dépense", "Record the expense") }).click();
  const close = page.getByRole("dialog").getByRole("button", { name: t("Fermer", "Close"), exact: true });
  const next = page.getByText(t("La suite", "What happens next"), { exact: true });
  const left = page.waitForURL((url) => url.pathname === "/finance/entries").then(() => undefined);
  const said = await Promise.race([next.waitFor().then(() => next.locator("xpath=ancestor::*[@role='dialog'][1]").innerText()), left]);
  if (said !== undefined) {
    await close.last().click();
    await left;
  }
  return said?.replace(/\s+/g, " ").trim();
}
