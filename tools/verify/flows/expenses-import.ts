/**
 * A company's old expenses, from its own files (#922, ADR-0021), with the invented files of
 * apps/api/src/imports/samples. As Direction: a workbook that holds its fuel twice, fill by fill and as
 * one line a month, is counted once; then a year with one sheet a month, a date in 2052 and a refund.
 * What the server saved is held against what was confirmed.
 *
 * Needs a slot that has not run it (`pnpm verify up --reseed`).
 * Run: pnpm verify drive flow:expenses-import --role direction --lang en (or --viewport 360x740)
 */
import type { DriveScript } from "../browser.js";
import { fileImport, SAMPLES } from "../file-import.js";
import { openListRow } from "../list-row.js";

/** What a person makes of words that are no category here. */
const CATEGORIES: readonly (readonly [string, string, string])[] = [
  ["Pneu", "Pièces de rechange", "Spare parts"],
  ["Vidange", "Réparations", "Repairs"],
  ["Réparation", "Réparations", "Repairs"],
  ["Assurance", "Assurance", "Insurance"],
  ["Carburant", "Carburant", "Fuel"],
];

const script: DriveScript = async (context) => {
  const { page, nav, quiet, shot, t, log } = context;
  const bring = fileImport(context);
  const cards = page.locator("[data-problem]");

  /** One answer for each group of rows with the same words. */
  async function settleWords() {
    for (let left = await cards.count(); left > 0; left = await cards.count()) {
      const card = cards.first();
      const about = (await card.getAttribute("data-problem"))!;
      const fix = card.getByRole("button", { name: /^(Corriger|Fix)/ });
      if (await fix.isDisabled()) {
        const [, french, english] = CATEGORIES.find(([start]) => about.includes(`:${start}`)) ?? [];
        if (french === undefined || english === undefined) throw new Error(`no answer for ${about}`);
        await card.getByRole("combobox").click();
        await page.getByRole("option", { name: t(french, english), exact: true }).click();
      }
      log(`fixes ${about}`);
      await fix.click();
      await page.locator(`[data-problem="${about}"]`).waitFor({ state: "detached", timeout: 15_000 });
    }
  }

  const answers = { branchCode: "DLA", paymentMethod: "CASH", categoryCode: "FUEL", "fuel-twice": "LEAVE_OUT", "unknown-vehicles": "WITHOUT_VEHICLE", refunds: "LEAVE_OUT", repeats: "INCLUDE", "already-recorded": "INCLUDE" };
  const once = await bring("/finance/entries", `${SAMPLES}08-tout-ensemble.xlsx`, "workbook", answers, 90, settleWords, ["Dépenses", "Carburant"]);
  if (once.totals["amountMinor"] !== 17_131_000) throw new Error("the fuel was not counted once");

  await bring("/more/import?kind=EXPENSES", `${SAMPLES}06-depenses-2025.xlsx`, "year", answers, 214, async () => {
    await settleWords();
    await quiet();
    await page.getByText(t("1 ligne à corriger", "1 row to fix")).first().waitFor({ timeout: 15_000 });
    await openListRow(page, "2052");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Date", exact: true }).fill("11/04/2025");
    await shot("year-date", { caption: "The date the file got wrong, beside what the file says" });
    await dialog.locator("button[type=submit]").click();
    await dialog.waitFor({ state: "detached", timeout: 15_000 });
  });

  await nav("/finance/entries");
  await quiet();
  await shot("entries-list", { caption: "The old expenses are in Money, each in its own month" });
};

export default script;
