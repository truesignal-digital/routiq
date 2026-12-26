/**
 * A company's suppliers and its opening stock, from its own files (#920, ADR-0021), with the
 * invented files of apps/api/src/imports/samples. As Direction or Admin: the supplier list goes
 * through its questions and rows to the supplier page; the stock of two stores goes through the
 * store of each sheet and the day of the count, and what the server saved is held against what
 * was confirmed and against the store value.
 *
 * Needs a slot that has not run it (`pnpm verify up --reseed`) with Stock on:
 * `pnpm --filter @routiq/api entitlement --workspace transports-ngwa --enable-module INVENTORY`
 * against the slot's database. With Stock off it stops after the page has said so.
 * Run: pnpm verify drive flow:stock-import --role admin --lang en (or --viewport 360x740)
 */
import { fileURLToPath } from "node:url";
import type { DriveScript } from "../browser.js";
import { openListActions } from "../list-toolbar.js";

const SAMPLES = fileURLToPath(new URL("../../../apps/api/src/imports/samples/", import.meta.url));

interface ImportRead {
  counts: { ready: number; toFix: number };
  questions: { code: string; type: string; answer?: string; suggestion?: string; options?: { code: string }[] }[];
  result?: { records: number; agreedRecords: number; totals: Record<string, number>; agreedTotals: Record<string, number> };
}

const script: DriveScript = async ({ page, nav, quiet, shot, t, log, apiGet }) => {
  const button = (name: string | RegExp) => page.getByRole("button", { name }).filter({ visible: true }).first();
  const next = t("Continuer", "Continue");
  const onRows = page.locator("[aria-current=page], [aria-selected=true]").filter({ hasText: t("Lignes", "Rows") }).first();
  const storeValue = async () => ((await apiGet("/v1/stock/summary")).body as { storeValueMinor?: number }).storeValueMinor;

  async function bring(from: string, file: string, name: string, given: Record<string, string>, ready: number) {
    await nav(from);
    await quiet();
    await (await openListActions(page)).getByRole("menuitem", { name: t("Importer", "Import"), exact: true }).click();
    await page.waitForURL(/\/more\/import/, { timeout: 10_000 });
    const input = page.locator("input[type=file]");
    await input.waitFor({ state: "attached", timeout: 15_000 });
    await quiet();
    await shot(`${name}-start`, { caption: "Import, opened from the list, already on the right kind of record" });
    await input.setInputFiles(`${SAMPLES}${file}`);
    await page.waitForURL(/\/more\/import\/[0-9a-f-]{36}/, { timeout: 30_000 });
    const importId = /import\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const read = async () => (await apiGet(`/v1/imports/${importId}`)).body as ImportRead;
    await page.locator("[data-column], [data-question]").or(onRows).first().waitFor({ timeout: 15_000 });
    await quiet();
    // With every column recognised, the import opens on its first question, or on its rows.
    if ((await page.locator("[data-column]").count()) > 0) {
      await shot(`${name}-columns`, { caption: "Each column of the file and where it goes" });
      const agree = page.locator("[id$='-agree']");
      while ((await agree.count()) > 0) await agree.first().click();
      await button(next).click();
      await quiet();
    }

    for (let round = 0; round < 4; round += 1) {
      const open = (await read()).questions.filter(({ answer }) => answer === undefined);
      if (open.length === 0) break;
      await shot(`${name}-questions-${round + 1}`, { caption: "What the file does not say is asked, never filled in" });
      for (const question of open) {
        const card = page.locator(`[data-question="${question.code}"]`);
        const wanted = given[question.code] ?? question.suggestion;
        if (question.type === "date") {
          await card.getByRole("button").filter({ hasText: /2026/ }).first().click();
          continue;
        }
        const index = question.options?.findIndex(({ code }) => code === wanted) ?? 0;
        await card.getByRole("radio").nth(Math.max(index, 0)).click();
      }
      await shot(`${name}-answers-${round + 1}`, { caption: "Answered by the person" });
      await button(next).click();
      await quiet();
    }
    if ((await onRows.count()) === 0) await button(next).click();
    await onRows.waitFor({ timeout: 15_000 });
    await quiet();
    await shot(`${name}-rows`, { caption: "The rows to fix come first, with their line in the file" });
    await button(next).click();
    await page.waitForURL(/step=check/, { timeout: 15_000 });
    await quiet();
    const checked = await read();
    log(`${file}: ${JSON.stringify(checked.counts)}`);
    if (checked.counts.ready !== ready) throw new Error(`${checked.counts.ready} rows ready, expected ${ready}`);
    await shot(`${name}-check`, { caption: "What will be saved, and what stays behind" });
    await page.getByRole("checkbox").click();
    await button(new RegExp(`(Importer|Import) ${ready}`)).click();
    await page.locator("[data-result=records]").waitFor({ timeout: 60_000 });
    await quiet();
    await shot(`${name}-result`, { caption: "What was saved beside what was confirmed" });
    const { result } = await read();
    log(`result: ${JSON.stringify(result)}`);
    if (result?.records !== ready || JSON.stringify(result.totals) !== JSON.stringify(result.agreedTotals)) {
      throw new Error("what was saved is not what was confirmed");
    }
    return result;
  }

  const kinds = ((await apiGet("/v1/import-kinds")).body as { kinds: { code: string; moduleOn: boolean }[] }).kinds;
  if (kinds.find(({ code }) => code === "STOCK")?.moduleOn !== true) {
    await nav("/more/import");
    await page.getByText(t("Articles et stock d'ouverture", "Items and opening stock")).first().waitFor({ timeout: 15_000 });
    await quiet();
    await shot("stock-off", { caption: "A company without Stock is told so before it starts" });
    log("Stock is off: the page says so and nothing else was tried");
    return;
  }

  await bring("/more/suppliers", "04-fournisseurs-texte-unicode.csv", "suppliers", { "phone-in-name": "SPLIT" }, 8);

  const before = (await storeValue()) ?? 0;
  const { totals } = await bring("/stock/parts", "03-stock-magasins.xlsx", "stock", { "hidden-rows": "INCLUDE", "branch.0": "DLA", "branch.1": "YDE" }, 15);
  const after = (await storeValue()) ?? 0;
  log(`store value ${before} → ${after}`);
  if (after - before !== totals["value"]) throw new Error("the store value did not grow by what was imported");
  await nav("/stock/parts");
  await quiet();
  await page.getByText("Liquide de refroidissement").filter({ visible: true }).first().waitFor({ timeout: 15_000 });
  await shot("stock-list", { caption: "The items are in Stock, in their own store" });
};

export default script;
