/**
 * A company's own vehicle file, from Excel to the vehicle list (#919, ADR-0021), with the
 * invented files of apps/api/src/imports/samples. As Direction or Admin: an old .xls is refused
 * in words; 01-vehicules-flotte.xlsx goes through its columns, questions, rows and check, the
 * server saves it, and the result is held against expected.json and the vehicle list; the same
 * file again leads to the import it already has. As any other role: no Import, and a closed page.
 *
 * Needs a slot that has not run it: `pnpm verify up --reseed` first.
 * Run: pnpm verify drive flow:vehicle-import --role admin --lang en (or --viewport 390x844)
 *      pnpm verify drive flow:vehicle-import --role cashier --lang en
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DriveContext, DriveScript } from "../browser.js";
import { openListActions } from "../list-toolbar.js";

const SAMPLES = fileURLToPath(new URL("../../../apps/api/src/imports/samples/", import.meta.url));
const FLEET = "01-vehicules-flotte.xlsx";

/** What this flow reads of `GET /v1/imports/:id`. */
interface ImportRead {
  counts: { ready: number; toFix: number; leftOut: number };
  totals: unknown;
  questions: { code: string; type: string; answer?: string; options?: { code: string }[] }[];
  problems: { field: string; words: string; rows: number }[];
  result?: { records: number; totals: Record<string, number>; agreedTotals: Record<string, number> };
}

async function closedForRole({ page, nav, quiet, shot, t, log, account }: DriveContext): Promise<void> {
  await nav("/assets/list");
  await quiet();
  if ((await page.locator("[data-slot='list-actions']").count()) !== 0) throw new Error(`${account.role} has list actions on /assets/list`);
  await nav("/more/import?kind=VEHICLES");
  await quiet();
  const closed = page.getByText(t("Votre rôle ne permet pas cette action.", "Your role does not allow this action."), { exact: true });
  await closed.waitFor({ state: "visible", timeout: 10_000 });
  if ((await page.locator("input[type=file]").count()) !== 0) throw new Error("the closed import page still offers a file input");
  log(`${account.role}: no Import on the vehicle list, /more/import closed`);
  await shot("import-closed", { caption: "A role that may not import finds the page closed", highlight: closed });
}

const script: DriveScript = async (ctx) => {
  const { page, nav, quiet, shot, t, log, apiGet, account } = ctx;
  if (account.role !== "ADMIN" && account.role !== "DIRECTOR") {
    await closedForRole(ctx);
    return;
  }

  const expected = (JSON.parse(readFileSync(`${SAMPLES}expected.json`, "utf8")) as Record<string, { vehicles: number }>)[FLEET];
  const vehicles = expected?.vehicles;
  if (vehicles === undefined) throw new Error(`expected.json has no count of vehicles for ${FLEET}`);
  const fleetSize = async () => ((await apiGet("/v1/assets/overview")).body as { total?: number }).total;
  const choose = (name: string) => page.locator("input[type=file]").setInputFiles(`${SAMPLES}${name}`);
  const button = (name: string | RegExp) => page.getByRole("button", { name }).filter({ visible: true }).first();
  const go = async (step: string, name: string) => {
    await button(name).click();
    await page.waitForURL(new RegExp(`step=${step}`), { timeout: 15_000 });
    await quiet();
  };
  const next = t("Continuer", "Continue");

  await nav("/assets/list");
  await quiet();
  await (await openListActions(page)).getByRole("menuitem", { name: t("Importer", "Import"), exact: true }).click();
  await page.waitForURL(/\/more\/import/, { timeout: 10_000 });
  await page.locator("input[type=file]").waitFor({ state: "attached", timeout: 15_000 });
  await quiet();
  await shot("import-start", { caption: "Import, opened from the vehicle list" });

  // 1. The Excel format of before 2007 is refused with what to do about it.
  await choose("10-ancien-excel-97.xls");
  const refused = page.getByRole("alert").filter({ hasText: ".xlsx" });
  await refused.waitFor({ state: "visible", timeout: 20_000 });
  log(`10-ancien-excel-97.xls: "${(await refused.innerText()).trim()}"`);
  await shot("import-old-excel", { caption: "An old Excel file is refused, with what to do about it", highlight: refused });

  // 2. A fleet file as companies keep them.
  await choose(FLEET);
  await page.waitForURL(/\/more\/import\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const importId = /import\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const read = async () => (await apiGet(`/v1/imports/${importId}`)).body as ImportRead;
  await page.locator("[data-column]").first().waitFor({ timeout: 15_000 });
  await quiet();
  await shot("import-columns", { caption: "Each column of the file and where it goes; a guess is marked" });
  const agree = page.locator("[id$='-agree']");
  while ((await agree.count()) > 0) await agree.first().click();
  await shot("import-columns-agreed", { caption: "The person agrees to each guess before going on" });
  await go("questions", next);

  await shot("import-questions", { caption: "What the file leaves open is asked once for the whole file" });
  const given: Record<string, string> = { "hidden-rows": "INCLUDE", "gone-rows": "INCLUDE", "asset-code": "PLATE", "in-service": "SINCE_PURCHASE" };
  for (let round = 0; round < 4; round += 1) {
    const open = (await read()).questions.filter(({ answer }) => answer === undefined);
    if (open.length === 0) break;
    for (const question of open) {
      const card = page.locator(`[data-question="${question.code}"]`);
      if (question.type === "date") {
        await card.getByRole("textbox").first().fill("01/12/2026");
        await page.keyboard.press("Tab");
        continue;
      }
      const wanted = question.options?.findIndex(({ code }) => code === given[question.code]) ?? 0;
      await card.getByRole("radio").nth(Math.max(wanted, 0)).click();
    }
    await shot(`import-answers-${round + 1}`, { caption: "Answered by the person, never ahead of them" });
    await button(next).click();
    await quiet();
  }
  if ((await read()).questions.some(({ answer }) => answer === undefined)) throw new Error("a question is still open after four rounds");
  await page.waitForURL(/step=rows/, { timeout: 15_000 });
  await quiet();

  const before = await read();
  log(`${FLEET}: ${JSON.stringify(before.counts)}`);
  await shot("import-rows", { caption: "Rows to fix come first, and the same words are fixed once" });
  for (const problem of before.problems.filter(({ rows }) => rows > 1)) {
    const card = page.locator(`[data-problem="${problem.field}:${problem.words}"]`);
    if (problem.field === "tankLitres") {
      // "2 x 300": two tanks are for the person to add up.
      await card.getByRole("textbox").fill("600");
      await shot("import-tank", { caption: "A tank written as 2 x 300 is asked about, never worked out" });
    } else {
      await card.getByRole("combobox").click();
      await page.getByRole("option", { name: t("Camion", "Truck"), exact: true }).click();
    }
    await card.getByRole("button").filter({ hasText: /\d/ }).first().click();
    await card.waitFor({ state: "detached", timeout: 15_000 });
  }
  await quiet();
  await shot("import-rows-fixed", { caption: "One answer settled all the rows with the same words" });
  await go("check", next);

  const checked = await read();
  log(`before confirming: ${JSON.stringify(checked.counts)}, totals ${JSON.stringify(checked.totals)}`);
  if (checked.counts.ready !== vehicles) throw new Error(`${checked.counts.ready} rows ready, expected.json says ${vehicles} vehicles`);
  await shot("import-check", { caption: "The file's own total walked to the total ROUTIQ will save" });
  const fleetBefore = await fleetSize();
  await page.getByRole("checkbox").click();
  await button(new RegExp(`${vehicles}`)).click();
  await page.waitForURL(/step=result/, { timeout: 15_000 });
  await shot("import-running", { caption: "The server saves the rows; the page can be closed" });
  await page.locator("[data-result=records]").waitFor({ timeout: 60_000 });
  await quiet();
  await shot("import-result", { caption: "What was saved beside what was confirmed" });

  const done = await read();
  log(`result: ${JSON.stringify(done.result)}; vehicles before ${JSON.stringify(fleetBefore)}, after ${JSON.stringify(await fleetSize())}`);
  if (done.result?.records !== vehicles) throw new Error(`${done.result?.records} vehicles saved, expected ${vehicles}`);
  if (JSON.stringify(done.result.totals) !== JSON.stringify(done.result.agreedTotals)) throw new Error("the saved total is not the confirmed total");

  // 3. The same file again leads to the import it already has.
  await nav("/more/import?kind=VEHICLES");
  await page.locator("input[type=file]").waitFor({ state: "attached", timeout: 15_000 });
  await choose(FLEET);
  const existing = page.getByRole("link", { name: t("Ouvrir cette importation", "Open that import") });
  await existing.waitFor({ state: "visible", timeout: 30_000 });
  await shot("import-again", { caption: "The same file again: it is not a second import", highlight: existing });
  await existing.click();
  await page.waitForURL(new RegExp(importId), { timeout: 10_000 });
  log("the same file again opens the first import");
};

export default script;
