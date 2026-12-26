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
import type { DriveScript } from "../browser.js";
import { fileImport, SAMPLES } from "../file-import.js";

const script: DriveScript = async (context) => {
  const { page, nav, quiet, shot, t, log, apiGet } = context;
  const bring = fileImport(context);
  const storeValue = async () => ((await apiGet("/v1/stock/summary")).body as { storeValueMinor?: number }).storeValueMinor;

  const kinds = ((await apiGet("/v1/import-kinds")).body as { kinds: { code: string; moduleOn: boolean }[] }).kinds;
  if (kinds.find(({ code }) => code === "STOCK")?.moduleOn !== true) {
    await nav("/more/import");
    await page.getByText(t("Articles et stock d'ouverture", "Items and opening stock")).first().waitFor({ timeout: 15_000 });
    await quiet();
    await shot("stock-off", { caption: "A company without Stock is told so before it starts" });
    log("Stock is off: the page says so and nothing else was tried");
    return;
  }

  await bring("/more/suppliers", `${SAMPLES}04-fournisseurs-texte-unicode.csv`, "suppliers", { "phone-in-name": "SPLIT" }, 8);

  const before = (await storeValue()) ?? 0;
  const { totals } = await bring("/stock/parts", `${SAMPLES}03-stock-magasins.xlsx`, "stock", { "hidden-rows": "INCLUDE", "branch.0": "DLA", "branch.1": "YDE" }, 15);
  const after = (await storeValue()) ?? 0;
  log(`store value ${before} → ${after}`);
  if (after - before !== totals["value"]) throw new Error("the store value did not grow by what was imported");
  await nav("/stock/parts");
  await quiet();
  await page.getByText("Liquide de refroidissement").filter({ visible: true }).first().waitFor({ timeout: 15_000 });
  await shot("stock-list", { caption: "The items are in Stock, in their own store" });
};

export default script;
