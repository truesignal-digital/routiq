/**
 * A company's people, km readings and vehicle papers, from its own files (#921, ADR-0021). As
 * Direction or Admin: the people come from the invented staff list of apps/api/src/imports/samples;
 * the readings and the papers come from two files made here with the plates or codes of the slot's own
 * vehicles, one plate nobody knows and one reading below a later one. What the server saved is held
 * against what was confirmed.
 *
 * Needs a slot that has not run it (`pnpm verify up --reseed`).
 * Run: pnpm verify drive flow:people-papers-import --role direction --lang en (or --viewport 360x740)
 */
import type { DriveScript } from "../browser.js";
import { fileImport, SAMPLES } from "../file-import.js";

const csv = (name: string, lines: readonly string[][]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.map((cells) => cells.join(";")).join("\n")) });

const script: DriveScript = async (context) => {
  const { page, nav, quiet, shot, t, apiGet } = context;
  const bring = fileImport(context);

  await bring("/more/people/staff", `${SAMPLES}05-personnel.xlsx`, "people", { "gone-rows": "LEAVE_OUT" }, 17, async () => {
    // ROUTIQ has no job of guard, so the person says what the two guards become.
    await page.getByRole("combobox", { name: t("Remplacer par", "Replace with") }).click();
    await page.getByRole("option", { name: t("Autre", "Other"), exact: true }).click();
    await page.getByRole("button", { name: t("Corriger les 2 lignes", "Fix all 2 rows") }).click();
    await page.getByText("Gardien").first().waitFor({ state: "detached", timeout: 15_000 });
  });
  await nav("/more/people/staff");
  await quiet();
  await shot("people-list", { caption: "The people are on the list, each in their own branch" });

  const fleet = ((await apiGet("/v1/assets")).body as { items: { registrationNumber: string | null; assetCode: string }[] }).items;
  const plates = fleet.map(({ registrationNumber, assetCode }) => registrationNumber ?? assetCode).slice(0, 4);
  const last = plates.length - 1;
  if (last < 1) throw new Error("the slot has fewer than two vehicles");

  await bring(
    "/more/import?kind=READINGS",
    csv("releves-compteurs.csv", [
      ["Véhicule", "Date", "Compteur"],
      ...plates.map((plate, index) => [plate.replaceAll(" ", "-").toLowerCase(), "02/01/2020", index === last ? "9 000 000 km" : `${index + 1} 500 km`]),
      ["ZZ 999 ZZ", "02/01/2020", "12 000"],
    ]),
    "readings",
    {},
    plates.length,
  );

  await bring(
    "/more/import?kind=DOCUMENTS",
    csv("papiers-par-vehicule.csv", [
      ["Immatriculation", "Assurance", "N° police d'assurance", "Visite technique"],
      ...plates.map((plate, index) => [plate, `31/0${index + 1}/2031`.replace("31/02", "28/02").replace("31/04", "30/04"), `AS-2031-${index + 1}`, index === last ? "en cours" : "30/06/2030"]),
      ["ZZ 999 ZZ", "31/12/2031", "AS-2031-9", ""],
    ]),
    "papers",
    {},
    last,
  );
};

export default script;
