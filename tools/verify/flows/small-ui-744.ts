import type { Page } from "playwright-core";
import { openSidebar, type DriveContext, type DriveScript } from "../browser.js";

/**
 * The pilot's small UI fixes (#744), by the role signed in.
 * Direction: Trucks Overview's km sentence counts only trucks with km above 0
 * (= `GET /v1/assets/usage`), with its own words when none is missing; the
 * documents tile equals the expired papers of `GET /v1/todo` plus the papers
 * due in `GET /v1/coming-up?days=30`, and the rows of the list under it; in French the
 * Dashboard's To do (See all) open-month row reads "Mois encore ouvert : novembre 2026".
 * Finance: VH001 → All actions → Log fuel offers no odometer and shows the
 * receipt photo without opening the optional details; saving it raises a
 * toast that sits at the top on a phone, clear of the bottom bar (checked only
 * at a phone width; a desktop run logs that it skipped the check).
 * Administrateur: the same form offers the odometer.
 * Run: pnpm verify drive flow:small-ui-744 --role director --lang fr
 *      pnpm verify drive flow:small-ui-744 --role finance --lang en --viewport 390x844
 *      pnpm verify drive flow:small-ui-744 --role admin --lang en
 */
const flow: DriveScript = async (ctx) => {
  if (ctx.account.role === "DIRECTOR") await overview(ctx);
  else await fuelForm(ctx);
};

async function overview({ page, t, nav, shot, quiet, log, apiGet, lang }: DriveContext) {
  await nav("/assets");
  const km = page.locator("[data-slot='km-coverage']");
  await km.waitFor();
  await page.locator("[data-slot='to-do-list']").or(page.getByText(t("Rien n'est dû", "Nothing is due"))).first().waitFor();
  await quiet();

  const usage = (await apiGet("/v1/assets/usage")).body as {
    vehicles: Array<{ assetCode: string; period: { km: number; known: boolean; tripsWithoutKm: number } }>;
  };
  const withKm = usage.vehicles.filter((v) => v.period.known && v.period.km > 0).map((v) => v.assetCode);
  const missing = usage.vehicles.reduce((sum, v) => sum + v.period.tripsWithoutKm, 0);
  const sentence = (await km.innerText()).trim();
  log(`km sentence: "${sentence}"; trucks with km > 0 per GET /v1/assets/usage: ${withKm.join(", ") || "none"} of ${usage.vehicles.length}; trips without km: ${missing}`);
  if (withKm.length < usage.vehicles.length) {
    const known = new RegExp(t(`connus pour ${withKm.length} camions? sur ${usage.vehicles.length}`, `known for ${withKm.length} of ${usage.vehicles.length} trucks`));
    if (!known.test(sentence)) throw new Error(`the km sentence does not count ${withKm.length} of ${usage.vehicles.length}: "${sentence}"`);
    if (missing === 0 && !sentence.includes(t("les autres n’ont aucun trajet terminé", "the others have no finished trip"))) {
      throw new Error(`no trip lacks km, yet the sentence does not say the others have no finished trip: "${sentence}"`);
    }
  }

  const [comingUp, todo] = await Promise.all([apiGet("/v1/coming-up?days=30"), apiGet("/v1/todo")]);
  const count = (body: unknown, code: string) => (body as { rows: Array<{ code: string }> }).rows.filter((row) => row.code === code).length;
  const expired = count(todo.body, "DOCUMENT_EXPIRED");
  const due = expired + count(comingUp.body, "DOCUMENT_DUE");
  if (due === 0) throw new Error("no DOCUMENT_EXPIRED in GET /v1/todo and no DOCUMENT_DUE in GET /v1/coming-up?days=30, so tile = list would prove nothing; reseed the slot");
  const tile = page.locator("[data-slot='metric-tile'][data-metric='documents-due'] [data-slot='metric-value']");
  if ((await tile.count()) !== 1) throw new Error(`expected one documents-due tile on Trucks Overview, found ${await tile.count()}`);
  const tileValue = Number((await tile.innerText()).replace(/\D/g, ""));
  const dueCard = page.locator("[data-slot='card']").filter({ has: page.getByText(t("Documents et entretiens à venir", "Documents and services due"), { exact: true }) });
  if ((await dueCard.count()) !== 1) throw new Error(`expected one "Documents and services due" card under the tiles, found ${await dueCard.count()}`);
  const rows = await dueCard.locator("[data-slot='to-do-row']").count();
  log(`documents tile ${tileValue}, rows in the list under it ${rows}, papers per the reads ${due} (${expired} expired in GET /v1/todo, ${due - expired} due in GET /v1/coming-up?days=30)`);
  if (tileValue !== due) throw new Error(`the documents tile says ${tileValue}, the reads give ${expired} expired + ${due - expired} due = ${due}`);
  if (rows !== tileValue) throw new Error(`the documents tile says ${tileValue}, the list under it has ${rows} rows`);
  await shot("trucks-overview", {
    caption: "Trucks Overview: km known only for trucks with km, and the documents tile equals its list",
    highlight: km,
  });

  if (lang !== "fr") return;
  await nav("/");
  await page.getByRole("link", { name: /^Tout voir/ }).or(page.getByRole("button", { name: /^Tout voir/ })).first().click();
  const openMonth = page.getByText(/^Mois encore ouvert : /).first();
  await openMonth.waitFor();
  const title = await openMonth.innerText();
  log(`Dashboard open-month row: "${title}"`);
  // French writes the month in lower case, as attention-words.test.tsx expects ("octobre 2026").
  if (!/^Mois encore ouvert : \p{Ll}+ \d{4}$/u.test(title)) throw new Error(`the open-month row should read "Mois encore ouvert : novembre 2026": "${title}"`);
  await shot("open-month", { caption: "To do in French: the open month reads Mois encore ouvert : novembre 2026", highlight: openMonth });
}

async function openFuelForm(page: Page, t: DriveContext["t"]) {
  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Camions", "Trucks") }).click();
  await page.getByRole("button", { name: /VH001/ }).first().click();
  await page.getByRole("heading", { level: 1, name: "VH001" }).waitFor();
  const more = page.getByRole("button", { name: t("Plus d'actions", "More actions"), exact: true });
  await ((await more.isVisible()) ? more : page.getByRole("button", { name: t("Plus", "More"), exact: true })).click();
  await page
    .getByRole("dialog", { name: t("Toutes les actions", "All actions") })
    .getByRole("button", { name: new RegExp(t("Enregistrer un plein", "Log fuel")) })
    .click();
  const form = page.getByRole("dialog", { name: t("Enregistrer un plein", "Log fuel") });
  await form.getByRole("button", { name: t("Enregistrer le plein", "Save fuel"), exact: true }).waitFor();
  return form;
}

async function fuelForm({ page, t, shot, quiet, log, account }: DriveContext) {
  const form = await openFuelForm(page, t);
  const odometer = form.getByText(/odometer|compteur/i).or(form.getByLabel(t("Relevé", "Reading"), { exact: true }));
  const odometerCount = await odometer.count();
  if (account.role !== "FINANCE") {
    if (odometerCount === 0) throw new Error(`${account.role}: the fuel form offers no odometer`);
    log(`${account.role}: the fuel form offers the odometer`);
    await shot("fuel-form-with-odometer", { caption: "As the Administrateur, the fuel form still offers the odometer", highlight: form });
    return;
  }
  if (odometerCount > 0) throw new Error(`FINANCE: the fuel form names the odometer ${odometerCount} time(s); the reading command refuses this role`);
  const receipt = form.getByText(t("Photo du reçu", "Receipt photo"), { exact: true });
  if (!(await receipt.isVisible())) throw new Error("FINANCE: the receipt photo is not visible without opening the optional details");
  log("FINANCE: no odometer in the fuel form; the receipt photo shows without opening the optional details");
  // The sheet slides up on a phone; shoot it once it has settled, with the receipt field on screen.
  await form.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  await receipt.scrollIntoViewIfNeeded();
  await shot("fuel-form-finance", {
    caption: "As Finance, the fuel form has no odometer field, and the receipt photo field shows without opening More details",
    highlight: form,
  });

  await form.getByLabel(t("Montant payé", "Amount paid"), { exact: true }).fill("12500");
  await form.getByRole("button", { name: t("Enregistrer le plein", "Save fuel"), exact: true }).click();
  await form.waitFor({ state: "detached" });
  const toast = page.locator("[data-slot='toast']").first();
  await toast.waitFor();
  await page.waitForTimeout(700);
  const viewport = page.viewportSize();
  const toastBox = await toast.boundingBox();
  const bar = page.locator("[data-slot='bottom-bar']");
  const barBox = (await bar.isVisible()) ? await bar.boundingBox() : null;
  log(`viewport ${viewport?.width}x${viewport?.height}; toast y ${toastBox?.y} h ${toastBox?.height}; bottom bar y ${barBox?.y ?? "none"}`);
  if (toastBox === null) throw new Error("the toast has no box");
  if (viewport === null || viewport.width >= 768) {
    log(`SKIPPED: the toast's phone position is not checked at ${viewport?.width ?? "an unknown"} px wide; rerun with --viewport 390x844 to check it`);
    await shot("fuel-toast", { caption: "The fuel expense's toast at desktop width; its phone position is checked only at 390 px", highlight: toast });
  } else {
    if (barBox === null) throw new Error("no bottom bar on a phone width");
    if (toastBox.y + toastBox.height >= barBox.y) throw new Error(`the toast (bottom ${toastBox.y + toastBox.height}) overlaps the bottom bar (top ${barBox.y})`);
    if (toastBox.y >= 200) throw new Error(`the toast is not at the top on a phone: y ${toastBox.y}`);
    log("phone: the toast sits at the top, clear of the bottom bar");
    // No highlight: the camera stays on the whole screen so the bottom bar is in the frame with the toast.
    await shot("fuel-toast", { caption: "The fuel expense's toast sits at the top of the phone screen, clear of the bottom bar at the bottom" });
  }
  await quiet();
}

export default flow;
