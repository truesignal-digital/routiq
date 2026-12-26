/**
 * A company's fuel fills with their litres (#923, ADR-0021), with the invented workbook of
 * apps/api/src/imports/samples. As Direction: its vehicles first, with their tanks, then its fuel
 * sheet: 40 fills, 6 900 litres, 5 865 000. What the server saved is held against what was confirmed.
 *
 * Needs a slot that has not run it (`pnpm verify up --reseed`).
 * Run: pnpm verify drive flow:fuel-import --role direction --lang en (or --viewport 360x740)
 */
import { readFileSync } from "node:fs";
import type { DriveScript } from "../browser.js";
import { fileImport, SAMPLES } from "../file-import.js";

const WORKBOOK = "08-tout-ensemble.xlsx";

const script: DriveScript = async (context) => {
  const { nav, quiet, shot } = context;
  const bring = fileImport(context);
  const { sheets } = (JSON.parse(readFileSync(`${SAMPLES}expected.json`, "utf8")) as Record<string, { sheets: { Véhicules: { rows: number }; Carburant: { rows: number; litres: number; total: number } } }>)[WORKBOOK]!;

  await bring("/assets/list", `${SAMPLES}${WORKBOOK}`, "vehicles", { "asset-code": "PLATE", assetClass: "TRUCK", branch: "DLA", "in-service": "SINCE_DATE", "in-service-date": "01/12/2025", "reading-date": "01/01/2026" }, sheets.Véhicules.rows, undefined, ["Véhicules"]);

  const { rows, litres, total } = sheets.Carburant;
  const fuel = await bring("/more/import?kind=FUEL", `${SAMPLES}${WORKBOOK}`, "fuel", { branchCode: "DLA", paymentMethod: "CASH", repeats: "INCLUDE", "unknown-vehicles": "WITHOUT_VEHICLE", "already-recorded": "INCLUDE" }, rows, undefined, ["Carburant"]);
  if (fuel.totals["litres"] !== litres || fuel.totals["amountMinor"] !== total) throw new Error(`saved ${JSON.stringify(fuel.totals)}, expected ${litres} litres and ${total}`);

  await nav("/finance/entries");
  await quiet();
  await shot("entries-list", { caption: "Each fill is an expense in Money, on its own day" });
};

export default script;
