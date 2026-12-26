import type { Page } from "playwright-core";
import type { DriveScript } from "../browser.js";
import { panelStep } from "../report-problem.js";

/**
 * A vehicle's warranties (#767), as the Administrator, on the vehicle with no
 * odometer reading: nothing on its Details tab at first; a warranty from
 * 1 January 2026 to 31 December 2027 up to 100,000 km, with its supplier
 * created in place and its PDF; in force by its dates while the odometer is
 * not known, in force at 80,000 km, past its limit at 101,000 km; corrected to
 * 120,000 km, which puts it back in force and keeps the first version; then
 * ended with a reason. Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:vehicle-warranties --role admin --lang en --viewport 390x844
 */
const SUPPLIER = "Concession Akwa";

type Warranty = { id: string; state: string | null; kmLimit: number | null; kmUnknown: boolean; artifacts: unknown[] };

/** A one-page made-up certificate, printed by the browser itself. */
const certificate = async (page: Page) => {
  const scratch = await page.context().newPage();
  await scratch.setContent(
    `<body style="font:16px Arial"><h1>Certificat de garantie</h1><p>Moteur et boîte de vitesses</p><p>1/1/2026 – 31/12/2027 · 100 000 km</p></body>`,
  );
  const pdf = await scratch.pdf({ format: "A5" });
  await scratch.close();
  return pdf;
};

const flow: DriveScript = async ({ page, nav, quiet, shot, t, log, apiGet }) => {
  const list = (await apiGet("/v1/assets")).body as { items: { id: string; assetCode: string; lifecycleStatus: string }[] };
  let vehicle: { id: string; assetCode: string } | undefined;
  for (const candidate of list.items.filter((row) => row.lifecycleStatus === "IN_SERVICE")) {
    const detail = (await apiGet(`/v1/assets/${candidate.id}`)).body as { lastReading: unknown };
    if (detail.lastReading === null) vehicle = candidate;
  }
  if (vehicle === undefined) throw new Error("no vehicle in service without an odometer reading: run pnpm verify up --reseed");
  const { id, assetCode } = vehicle;
  const read = async () => ((await apiGet(`/v1/assets/${id}/warranties`)).body as { warranties: Warranty[] }).warranties;
  const expectLatest = async (state: string, extra: Partial<Warranty> = {}) => {
    const latest = (await read()).filter((warranty) => warranty.state !== null);
    const [one] = latest;
    if (latest.length !== 1 || one === undefined) throw new Error(`expected one current warranty, got ${JSON.stringify(latest)}`);
    for (const [key, value] of Object.entries({ state, ...extra })) {
      if (one[key as keyof Warranty] !== value) throw new Error(`${key}: expected ${String(value)}, got ${JSON.stringify(one)}`);
    }
    log(`GET warranties: ${one.state}, limit ${String(one.kmLimit)}, odometer ${one.kmUnknown ? "not known" : "known"}`);
  };

  const card = page.locator('[data-slot="card"]').filter({ has: page.getByRole("heading", { name: t("Garanties", "Warranties"), exact: true }) });
  const row = card.getByRole("button", { name: new RegExp(SUPPLIER) });
  const shotCard = async (name: string, caption: string) => {
    await card.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await quiet();
    await shot(name, { caption, highlight: card });
  };
  const details = async () => {
    await nav(`/assets/${id}/details`);
    await page.getByRole("heading", { level: 1, name: assetCode }).waitFor({ timeout: 30_000 });
    await quiet();
  };
  const action = async (name: string) => {
    const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
    if (await more.isVisible()) await more.click();
    else {
      // On a phone the header has no button; "More" is on the Overview tab.
      await nav(`/assets/${id}`);
      await page.getByRole("button", { name: t("Plus", "More"), exact: true }).click();
    }
    await page
      .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
      .getByRole("button", { name: new RegExp(name) })
      .click();
    return page.getByRole("dialog", { name });
  };
  const odometer = async (km: number) => {
    const form = await action(t("Relever le compteur", "Record the km"));
    await form.getByLabel(t("Km au compteur", "Km on the dashboard")).fill(String(km));
    await form.getByRole("button", { name: t("Enregistrer le relevé", "Record the reading"), exact: true }).click();
    await form.waitFor({ state: "hidden", timeout: 20_000 });
    await details();
  };

  await details();
  if (await card.isVisible()) throw new Error("a vehicle with no warranty shows the card");
  await shot("none", { caption: "A vehicle with no warranty shows nothing about it" });

  const add = await action(t("Ajouter une garantie", "Add a warranty"));
  await add.getByRole("combobox", { name: t("Fournisseur", "Supplier") }).click();
  await page.getByPlaceholder(t("Rechercher un fournisseur", "Search a supplier")).fill(SUPPLIER);
  await page.getByRole("button", { name: t(`Créer le fournisseur «\u202f${SUPPLIER}\u202f»`, `Create supplier “${SUPPLIER}”`) }).click();
  await page.getByRole("button", { name: t("Ajouter le fournisseur", "Add supplier"), exact: true }).click();
  await add.getByRole("combobox", { name: t("Fournisseur", "Supplier") }).filter({ hasText: SUPPLIER }).waitFor();
  await add.getByRole("textbox", { name: new RegExp(t("Ce qui est couvert", "What is covered")) }).fill(t("Moteur et boîte de vitesses", "Engine and gearbox"));
  await add.getByLabel(t("Début de garantie", "Warranty starts")).fill("01/01/2026");
  await add.getByLabel(t("Fin de garantie", "Warranty ends")).fill("31/12/2027");
  await add.getByRole("textbox", { name: new RegExp(t("Limite en km", "Km limit")) }).fill("100000");
  await add.getByLabel(t("Ajouter une photo ou un fichier", "Add a photo or a file")).setInputFiles({
    name: "garantie.pdf",
    mimeType: "application/pdf",
    buffer: await certificate(page),
  });
  await add.getByText("garantie.pdf").waitFor();
  await quiet();
  await shot("form", { caption: "Supplier, dates and km limit" });
  await add.getByText("garantie.pdf").scrollIntoViewIfNeeded();
  await shot("form-pdf", { caption: "The warranty paper goes with it" });
  await add.getByRole("button", { name: t("Enregistrer la garantie", "Save the warranty"), exact: true }).click();
  await add.waitFor({ state: "hidden", timeout: 20_000 });
  await details();
  await row.waitFor({ timeout: 20_000 });
  await expectLatest("IN_FORCE", { kmUnknown: true, kmLimit: 100_000 });
  await shotCard("km-not-known", "No odometer reading yet: judged by its dates, and it says so");

  await odometer(80_000);
  await expectLatest("IN_FORCE", { kmUnknown: false });
  await shotCard("in-force", "At 80,000 km it is in force");

  await odometer(101_000);
  await expectLatest("KM_PASSED");
  await shotCard("limit-passed", "At 101,000 km its limit is passed");

  await row.click();
  const panel = page.getByRole("dialog");
  await panel.getByText("garantie.pdf").waitFor();
  await quiet();
  await shot("record", { caption: "The warranty opens beside the vehicle, says why it no longer covers it, and holds its PDF" });
  // The record's only other step would sit behind "More actions".
  if (await panel.getByRole("button", { name: t("Autres actions", "More actions"), exact: true }).isVisible()) {
    throw new Error("a warranty past its km limit still offers to end it");
  }
  await panel.getByRole("button", { name: t("Corriger la garantie", "Correct the warranty"), exact: true }).click();
  const correct = page.getByRole("dialog", { name: t("Corriger la garantie", "Correct the warranty") });
  await correct.getByRole("textbox", { name: new RegExp(t("Limite en km", "Km limit")) }).fill("120000");
  await shot("correct", { caption: "A correction starts from the terms already written" });
  await correct.getByRole("button", { name: t("Enregistrer la correction", "Save the correction"), exact: true }).click();
  await correct.waitFor({ state: "hidden", timeout: 20_000 });
  await details();
  await expectLatest("IN_FORCE", { kmLimit: 120_000 });
  if ((await read()).length !== 2) throw new Error("the version that was corrected is not kept");
  if ((await row.count()) !== 1) throw new Error("the replaced version is still listed on the card");

  await row.click();
  await panel.getByText(t("Limite en km", "Km limit")).waitFor();
  await quiet();
  await shot("corrected", { caption: "120,000 km puts it back in force; the first version is kept below, with the PDF" });
  await (await panelStep({ page, t }, panel, t("Mettre fin à la garantie", "End the warranty"))).click();
  const end = page.getByRole("dialog", { name: t("Mettre fin à la garantie", "End the warranty") });
  await end.getByRole("textbox", { name: t("Motif de l'arrêt", "Reason for ending it") }).fill(t("Moteur réparé ailleurs", "Engine repaired elsewhere"));
  await shot("end", { caption: "Ending one early asks why" });
  await end.getByRole("button", { name: t("Mettre fin à la garantie", "End the warranty"), exact: true }).click();
  await end.waitFor({ state: "hidden", timeout: 20_000 });
  await details();
  await expectLatest("ENDED");
  await shotCard("ended", "It stays on the vehicle, marked as ended");
  await row.click();
  await panel.getByText(t("Arrêtée le", "Ended on"), { exact: true }).waitFor();
  await quiet();
  await shot("ended-record", { caption: "The day it stopped, the reason and the first end date" });

  await nav(`/assets/${id}/history`);
  await page.getByText(t("a ajouté une garantie", "added a warranty")).first().waitFor({ timeout: 30_000 });
  await quiet();
  await shot("history", { caption: "Added, corrected and ended are in the vehicle's history" });
};

export default flow;
