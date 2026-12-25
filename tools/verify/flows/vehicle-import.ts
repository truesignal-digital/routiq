/**
 * Vehicle CSV import (#749). As Direction or Admin: a file whose capacities are
 * grouped by thousands stops before sending; a valid file registers its rows
 * through register-asset with origin CSV_IMPORT; the same file again creates
 * nothing. As any other role: no Import in the list's menu and a closed import page.
 *
 * Needs VH101 and VH102 absent: on a slot that already ran it, `pnpm verify up --reseed` first.
 * Run: pnpm verify drive flow:vehicle-import --role admin --lang en (or --viewport 360x740)
 *      pnpm verify drive flow:vehicle-import --role cashier --lang en
 */
import type { Page } from "playwright-core";
import type { DriveContext, DriveScript } from "../browser.js";
import { openListActions } from "../list-toolbar.js";

// The headers of a template downloaded before "Asset class" became "Type": they must still import.
// French headers, semicolons and a byte-order mark: the shape Excel saves in fr-CM.
const AMBIGUOUS_CSV = "﻿Code de l'actif;Classe d'actif;Agence;Capacité\nVH201;TRUCK;DLA;30,000\nVH202;TRUCK;DLA;30.000\n";
const VALID_CSV = [
  "Asset code,Asset class,Branch,Registration number,Make,Model,Year,Capacity,Capacity unit",
  "VH101,TRUCK,DLA,LT 101 AA,Renault,Kerax,2019,30,Tonnes",
  "VH102,TRUCK,Yaoundé,CE 102 BB,Mercedes,Actros,2021,25.5,Tonnes",
  "",
].join("\n");

const REGISTER_ROUTE = /\/v1\/commands\/register-asset$/;

async function chooseCsv(page: Page, name: string, text: string): Promise<void> {
  await page.locator("input[type=file]").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });
}

function statusRows(page: Page, status: string) {
  // A phone shows the same rows as a list, without cells.
  return page
    .locator("[data-slot='data-table-row']")
    .or(page.getByRole("row"))
    .filter({ has: page.getByText(status, { exact: true }) });
}

async function registeredCodes(apiGet: DriveContext["apiGet"], search: string): Promise<string[]> {
  const body = (await apiGet(`/v1/assets?search=${search}`)).body as { items?: { assetCode: string }[] };
  return (body.items ?? []).map((a) => a.assetCode).filter((code) => code.startsWith(search));
}

async function closedForRole(ctx: DriveContext): Promise<void> {
  const { page, nav, quiet, shot, t, log } = ctx;
  await nav("/assets/list");
  await quiet();
  if ((await page.locator("[data-slot='list-actions']").count()) !== 0) throw new Error(`${ctx.account.role} has list actions on /assets/list`);
  log(`${ctx.account.role}: no Import action on /assets/list`);
  await nav("/assets/import");
  await quiet();
  const closed = page.getByText(t("Votre rôle ne permet pas cette action.", "Your role does not allow this action."), { exact: true });
  await closed.waitFor({ state: "visible", timeout: 10_000 });
  if ((await page.locator("input[type=file]").count()) !== 0) throw new Error("the closed import page still offers a file input");
  log(`${ctx.account.role}: /assets/import shows the closed state`);
  await shot("import-closed", { caption: "A role that may not register a vehicle finds the import page closed", highlight: closed });
}

const script: DriveScript = async (ctx) => {
  const { page, nav, quiet, shot, t, log, apiGet, account } = ctx;
  if (account.role !== "ADMIN" && account.role !== "DIRECTOR") {
    await closedForRole(ctx);
    return;
  }

  const already = await registeredCodes(apiGet, "VH10");
  if (already.includes("VH101") || already.includes("VH102")) {
    throw new Error(`VH101/VH102 already exist (${already.join(", ")}); run pnpm verify up --reseed on this slot first`);
  }

  const registerOrigins: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !REGISTER_ROUTE.test(request.url())) return;
    const body = request.postDataJSON() as { envelope?: { origin?: string } } | null;
    registerOrigins.push(body?.envelope?.origin ?? "none");
  });
  // A function, so the count is read fresh after each step rather than narrowed by the previous check.
  const sent = () => registerOrigins.length;

  await nav("/assets/list");
  await quiet();
  await (await openListActions(page)).getByRole("menuitem", { name: t("Importer", "Import"), exact: true }).click();
  await page.waitForURL(/\/assets\/import$/, { timeout: 10_000 });
  await page.locator("input[type=file]").waitFor({ state: "attached", timeout: 15_000 });

  // 1. Thousands grouped with a comma or a point: both rows stop.
  await chooseCsv(page, "ambiguous.csv", AMBIGUOUS_CSV);
  const toFix = t("À corriger", "To fix");
  const unclear = t(
    "Capacité : nombre ambigu. Écrivez 1500 pour mille cinq cents, ou 1,5 pour un et demi",
    "Capacity: unclear number. Write 1500 for one thousand five hundred, or 1,5 for one and a half",
  );
  await statusRows(page, toFix).first().waitFor({ state: "visible", timeout: 10_000 });
  const fixRows = statusRows(page, toFix);
  if ((await fixRows.count()) !== 2) throw new Error(`ambiguous.csv: expected 2 rows "${toFix}", got ${await fixRows.count()}`);
  // The preview names rows by file line, not by asset code: VH201 is row 2, VH202 row 3.
  for (const line of ["2", "3"]) {
    const row = fixRows.filter({
      has: page.getByText(line, { exact: true }).or(page.getByText(t(`Ligne ${line}`, `Row ${line}`), { exact: true })),
    });
    if ((await row.count()) !== 1) throw new Error(`ambiguous.csv: row ${line} is not "${toFix}"`);
    if ((await row.getByText(unclear).count()) !== 1) throw new Error(`ambiguous.csv: row ${line} does not say "${unclear}"`);
  }
  const noRows = page.getByRole("button", { name: t("Aucune ligne à importer", "No rows to import"), exact: true });
  await noRows.waitFor({ state: "visible", timeout: 5_000 });
  if (!(await noRows.isDisabled())) throw new Error("the confirm button reads No rows to import but can still be pressed");
  log(`ambiguous.csv: rows 2 and 3 (VH201, VH202) "${toFix}" with "${unclear}"; confirm reads "No rows to import" and is disabled`);
  await shot("import-ambiguous", { caption: "30,000 and 30.000 are both marked To fix as an unclear number; nothing can be imported" });
  if (sent() !== 0) throw new Error(`ambiguous.csv sent ${sent()} register-asset request(s)`);
  const vh20 = await registeredCodes(apiGet, "VH20");
  if (vh20.length !== 0) throw new Error(`GET /v1/assets?search=VH20 found ${vh20.join(", ")}`);
  log("ambiguous.csv: no register-asset request, GET /v1/assets?search=VH20 empty");

  // 2. A valid file: both rows go through register-asset.
  await page.getByRole("button", { name: t("Choisir un autre fichier", "Choose another file") }).waitFor({ state: "visible" });
  await chooseCsv(page, "valid.csv", VALID_CSV);
  const summary = page.getByText(t("2 lignes prêtes, 0 ligne à corriger", "2 rows ready, 0 rows to fix"), { exact: true });
  await summary.waitFor({ state: "visible", timeout: 10_000 });
  await shot("import-valid-preview", { caption: "The valid file previews as 2 rows ready, 0 rows to fix", highlight: summary });
  await page.getByRole("button", { name: t("Importer 2 camions", "Import 2 trucks"), exact: true }).click();
  const result = page.getByText(
    t("2 enregistrés, 0 en attente d'approbation, 0 en échec, 0 ligne non envoyée", "2 registered, 0 awaiting approval, 0 failed, 0 rows not sent"),
    { exact: true },
  );
  await result.waitFor({ state: "visible", timeout: 30_000 });
  if (sent() !== 2) throw new Error(`valid.csv: expected 2 register-asset requests, saw ${sent()}`);
  const notCsv = registerOrigins.filter((origin) => origin !== "CSV_IMPORT");
  if (notCsv.length > 0) throw new Error(`valid.csv: register-asset sent with origin ${registerOrigins.join(", ")}, expected CSV_IMPORT on every row`);
  log(`valid.csv: "${await result.innerText()}" after ${sent()} register-asset requests, origins ${registerOrigins.join(", ")}`);
  await shot("import-result", { caption: "Two vehicles registered through the same command as the form", highlight: result });
  await quiet();
  const vh10 = await registeredCodes(apiGet, "VH10");
  if (!vh10.includes("VH101") || !vh10.includes("VH102")) throw new Error(`after import GET /v1/assets?search=VH10 lists ${vh10.join(", ") || "nothing"}`);

  // 3. The same file again: nothing is created twice.
  await page.getByRole("button", { name: t("Choisir un autre fichier", "Choose another file") }).waitFor({ state: "visible" });
  await chooseCsv(page, "valid.csv", VALID_CSV);
  const replayed = statusRows(page, t("Déjà importé", "Already imported"));
  // The code column is named by the preset vocabulary (Truck code, Code du camion), so match the issue, not the field.
  const blocked = statusRows(page, toFix).filter({ hasText: t(" : déjà enregistré", ": already registered") });
  await replayed.or(blocked).first().waitFor({ state: "visible", timeout: 10_000 });
  await quiet();
  const replayedCount = await replayed.count();
  const blockedCount = await blocked.count();
  log(`valid.csv again: ${replayedCount} row(s) "Already imported", ${blockedCount} row(s) "${toFix}" with "<code>: already registered"`);
  await shot("import-again", { caption: "The same file again: both vehicles are recognised as already registered" });
  const confirmAgain = page.getByRole("button", { name: t("Aucune ligne à importer", "No rows to import"), exact: true });
  if (blockedCount === 2 && (await confirmAgain.count()) === 1) {
    if (!(await confirmAgain.isDisabled())) throw new Error("second upload: No rows to import can still be pressed");
  } else if (replayedCount !== 2) {
    throw new Error(`second upload: expected both rows "Already imported" or "${toFix}" as already registered, got ${replayedCount} and ${blockedCount}`);
  }
  if (sent() !== 2) throw new Error(`second upload sent more register-asset requests: ${sent()} in total`);
  const after = (await registeredCodes(apiGet, "VH10")).filter((code) => code === "VH101" || code === "VH102");
  if (after.length !== 2) throw new Error(`after the second upload VH101/VH102 appear ${after.length} times`);
  log(`after the second upload: VH101/VH102 listed ${after.length} times, register-asset requests still ${sent()}`);

  await nav("/assets");
  await quiet();
};

export default script;
