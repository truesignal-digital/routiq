import { fileURLToPath } from "node:url";
import type { Locator } from "playwright-core";
import type { DriveContext } from "./browser.js";
import { openListActions } from "./list-toolbar.js";

/** The invented customer files the API tests read. */
export const SAMPLES = fileURLToPath(new URL("../../apps/api/src/imports/samples/", import.meta.url));

interface ImportRead {
  sheets: { name: string; included: boolean }[];
  counts: { ready: number; toFix: number };
  questions: { code: string; type: string; answer?: string; suggestion?: string; options?: { code: string }[] }[];
  result?: { records: number; agreedRecords: number; totals: Record<string, number>; agreedTotals: Record<string, number> };
}

/** Takes one file through the whole import, and holds what was saved against what was confirmed. */
export function fileImport({ page, nav, quiet, shot, t, log, apiGet }: DriveContext) {
  const button = (name: string | RegExp) => page.getByRole("button", { name }).filter({ visible: true }).first();
  const next = t("Continuer", "Continue");
  const onRows = page.locator("[aria-current=page], [aria-selected=true]").filter({ hasText: t("Lignes", "Rows") }).first();
  /** Ticks these sheets and no other, one at a time as each is read again. */
  async function chooseSheets(wanted: readonly string[], now: () => Promise<ImportRead["sheets"]>) {
    for (const { name, included } of await now()) {
      if (included === wanted.includes(name)) continue;
      await page.getByRole("checkbox", { name: new RegExp(`^${name}\\b`) }).click();
      for (let tries = 0; (await now()).find((sheet) => sheet.name === name)?.included === included; tries += 1) {
        if (tries > 40) throw new Error(`sheet ${name} did not change`);
        await page.waitForTimeout(250);
      }
    }
  }
  /** `from` is a list with Import in its menu, or the import page itself; `file` is a path or a file made here; `sheets` are the ones to read. */
  return async function bring(from: string, file: Parameters<Locator["setInputFiles"]>[0], name: string, given: Record<string, string>, ready: number, fix?: () => Promise<void>, sheets?: readonly string[]) {
    await nav(from);
    await quiet();
    if (!from.startsWith("/more/import")) {
      await (await openListActions(page)).getByRole("menuitem", { name: t("Importer", "Import"), exact: true }).click();
    }
    await page.waitForURL(/\/more\/import/, { timeout: 10_000 });
    const input = page.locator("input[type=file]");
    await input.waitFor({ state: "attached", timeout: 15_000 });
    await quiet();
    await shot(`${name}-start`, { caption: "Import, already on the right kind of record" });
    await input.setInputFiles(file);
    await page.waitForURL(/\/more\/import\/[0-9a-f-]{36}/, { timeout: 30_000 });
    const importId = /import\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const read = async () => (await apiGet(`/v1/imports/${importId}`)).body as ImportRead;
    await page.locator("[data-column], [data-question]").or(onRows).first().waitFor({ timeout: 15_000 });
    await quiet();
    if (sheets !== undefined) {
      await chooseSheets(sheets, async () => (await read()).sheets);
      await quiet();
    }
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
          const day = given[question.code];
          if (day === undefined) await card.getByRole("button").filter({ hasText: /2026/ }).first().click();
          else {
            await card.getByRole("textbox").first().fill(day);
            await page.keyboard.press("Tab");
          }
          continue;
        }
        const index = question.options?.findIndex(({ code }) => code === wanted) ?? 0;
        // Many choices are a list, few are shown at once.
        if ((await card.getByRole("combobox").count()) > 0) {
          await card.getByRole("combobox").click();
          await page.getByRole("option").nth(Math.max(index, 0)).click();
        } else await card.getByRole("radio").nth(Math.max(index, 0)).click();
      }
      await shot(`${name}-answers-${round + 1}`, { caption: "Answered by the person" });
      await button(next).click();
      await quiet();
    }
    if ((await onRows.count()) === 0) await button(next).click();
    await onRows.waitFor({ timeout: 15_000 });
    await quiet();
    await shot(`${name}-rows`, { caption: "The rows to fix come first, with their line in the file" });
    if (fix !== undefined) {
      await fix();
      await quiet();
      await shot(`${name}-fixed`, { caption: "One fix for every row with the same words" });
    }
    await button(next).click();
    await page.waitForURL(/step=check/, { timeout: 15_000 });
    await quiet();
    const checked = await read();
    log(`${name}: ${JSON.stringify(checked.counts)}`);
    if (checked.counts.ready !== ready) throw new Error(`${checked.counts.ready} rows ready, expected ${ready}`);
    await shot(`${name}-check`, { caption: "What will be saved, and what stays behind" });
    await page.getByRole("checkbox").click();
    await button(new RegExp(`(Importer|Import) ${ready}`)).click();
    await page.locator("[data-result=records]").waitFor({ timeout: 60_000 });
    await quiet();
    await shot(`${name}-result`, { caption: "What was saved beside what was confirmed" });
    const { result } = await read();
    log(`result: ${JSON.stringify(result)}`);
    if (result?.records !== ready || Object.entries(result.agreedTotals).some(([field, agreed]) => result.totals[field] !== agreed)) {
      throw new Error("what was saved is not what was confirmed");
    }
    return result;
  }
}
