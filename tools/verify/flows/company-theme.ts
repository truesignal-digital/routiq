import { PASSENGER_WORKSPACE } from "../accounts.js";
import type { DriveScript } from "../browser.js";
import { describe, pageNow, readShifts } from "../shifts.js";

/**
 * The app's theme. On a slot where nobody has chosen, the Dashboard proposes
 * the four themes, above the cards and never as one of them, and nothing moves
 * when it loads: Ocean is tried on the whole app, then used, and the card is gone. A reload never paints another theme first. In Company settings each
 * theme is tried, cancelled once, saved, and looked at on the Dashboard, the
 * trucks list and one truck, light and dark; it ends on ROUTIQ, still not asked.
 * Mutates the slot: the theme is chosen for good, so the proposal shows once per seed.
 * Run: pnpm verify drive flow:company-theme --role director --lang fr  (and --viewport 360x780)
 */
type Theme = "ROUTIQ" | "OCEAN" | "FOREST" | "PLUM";

const flow: DriveScript = async ({ page, account, t, shot, quiet, log, nav, apiGet }) => {
  const expect = (ok: boolean, what: string) => {
    log(`${ok ? "PASS" : "FAIL"} ${what}`);
    if (!ok) throw new Error(what);
  };
  page.setDefaultTimeout(15_000);
  const names: Record<Theme, string> = {
    ROUTIQ: "ROUTIQ",
    OCEAN: t("Océan", "Ocean"),
    FOREST: t("Forêt", "Forest"),
    PLUM: t("Prune", "Plum"),
  };
  const shown = () => page.evaluate(() => document.documentElement.dataset.theme ?? "ROUTIQ");
  const stored = async () => ((await apiGet("/v1/me")).body as { companyTheme?: Theme }).companyTheme;
  const picture = (theme: Theme) => page.getByRole("radio", { name: names[theme], exact: true });
  const button = (fr: string, en: string) => page.getByRole("button", { name: t(fr, en), exact: true });
  const vehicle = account.workspace === PASSENGER_WORKSPACE ? "LV-COA-02" : "VH003";
  const proposal = page.locator("[data-slot=theme-proposal]");

  /** The page itself, with its figures: the address alone still shows the page before it. */
  const dashboardDrawn = async () => {
    await page.getByRole("heading", { level: 1, name: t("Tableau de bord", "Dashboard"), exact: true }).waitFor();
    await page.locator("[data-slot='dashboard-home'] [data-card]").first().waitFor();
    await page.waitForFunction(() => document.querySelector("[data-slot='dashboard-home'] [data-slot='skeleton']") === null);
    await quiet();
  };
  const dashboard = async () => {
    await nav("/");
    await dashboardDrawn();
  };

  // The Dashboard and the settings, whichever way this run starts.
  await dashboard();
  const chosen = await stored();
  if (chosen === undefined) {
    await proposal.waitFor();
    await page.reload();
    await dashboardDrawn();
    await page.waitForTimeout(1_000);
    const moved = describe(await readShifts(page), 0, await pageNow(page));
    expect(moved.length === 0, `nothing moves as the Dashboard loads with the proposal${moved.map((line) => ` · ${line}`).join("")}`);
    const outside = await proposal.evaluate(
      (element) => element.closest("[data-slot='dashboard-board'], [data-card]") === null && element.querySelector("[id^='dashboard-grip']") === null,
    );
    expect(outside, "the proposal is outside the cards a person arranges, and has no handle");
    await shot("proposal", { caption: "Nobody has chosen yet: the Dashboard proposes the four themes" });
    await picture("OCEAN").check({ force: true });
    expect((await shown()) === "OCEAN", "a theme picked in the proposal is tried on the whole app");
    expect((await stored()) === undefined, "trying a theme stores nothing");
    await page.waitForTimeout(400);
    await shot("proposal-trying", { caption: "Ocean is tried on the whole app before anyone else sees it" });
    await button("Utiliser Océan", "Use Ocean").click();
    await proposal.waitFor({ state: "detached" });
    expect((await stored()) === "OCEAN", "the choice is stored for the company");
    await quiet();
  } else {
    log(`the company already chose ${chosen}: the proposal needs a fresh slot`);
    expect((await proposal.count()) === 0, "a company that chose is not asked again");
  }

  const settings = async (theme: Theme) => {
    await nav("/more/company");
    await picture(theme).waitFor({ state: "attached" });
    await quiet();
  };
  const save = async (theme: Theme) => {
    await settings(theme);
    if ((await stored()) === theme) return;
    await picture(theme).check({ force: true });
    await button("Enregistrer le thème", "Save theme").click();
    await button("Annuler", "Cancel").waitFor({ state: "detached" });
    expect((await stored()) === theme && (await shown()) === theme, `${theme} is saved and shown`);
  };

  await save("OCEAN");
  await settings("PLUM");
  await picture("PLUM").check({ force: true });
  expect((await shown()) === "PLUM", "a theme picked in Company settings is tried on the whole app");
  await page.waitForTimeout(400);
  await shot("settings-trying", { caption: "In Company settings, Plum is tried before it is saved" });
  await button("Annuler", "Cancel").click();
  expect((await shown()) === "OCEAN", "Cancel puts the company's theme back");
  await page.waitForTimeout(400);
  await shot("settings", { caption: "Cancelled: the app is in the company's theme again" });

  // Every theme the page wears from its first paint on a reload.
  await page.addInitScript({
    content: `(() => {
      const worn = (window.__worn = []);
      new MutationObserver(() => {
        const root = document.documentElement;
        const theme = root ? root.dataset.theme || "" : "";
        if (root && (theme !== "" || document.querySelector("#root > *")) && worn.at(-1)?.theme !== theme) worn.push({ theme, at: performance.now() });
      }).observe(document, { attributes: true, childList: true, subtree: true });
    })()`,
  });
  await page.reload();
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  await quiet();
  const reload = await page.evaluate(() => ({
    worn: (window as unknown as { __worn: { theme: string; at: number }[] }).__worn,
    paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0,
  }));
  log(`reload: ${JSON.stringify(reload)}`);
  expect(
    reload.worn.length > 0 && reload.worn.every(({ theme }) => theme === "OCEAN") && (reload.worn[0]?.at ?? Infinity) <= reload.paint,
    "a reload is in the company's theme from its first paint",
  );

  const dark = async (on: boolean) => {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), on);
    await page.waitForTimeout(400);
  };
  for (const theme of ["OCEAN", "FOREST", "PLUM", "ROUTIQ"] as const) {
    await save(theme);
    const name = theme.toLowerCase();
    await dashboard();
    expect((await proposal.count()) === 0, "the Dashboard does not ask again");
    await page.locator("[data-slot='toast']").first().waitFor({ state: "detached" });
    await shot(`${name}-dashboard`, { caption: `The Dashboard in ${names[theme]}` });
    await dark(true);
    await shot(`${name}-dashboard-dark`, { caption: `The Dashboard in ${names[theme]}, dark` });
    await dark(false);
    await nav("/assets/list");
    await quiet();
    await shot(`${name}-trucks`, { caption: `The trucks list in ${names[theme]}` });
    await page.getByRole("button", { name: vehicle }).or(page.getByRole("link", { name: vehicle })).first().click();
    await page.getByRole("heading", { level: 1, name: vehicle }).waitFor({ timeout: 90_000 });
    await quiet();
    await shot(`${name}-truck`, { caption: `${vehicle} in ${names[theme]}` });
    await dark(true);
    await shot(`${name}-truck-dark`, { caption: `${vehicle} in ${names[theme]}, dark` });
    await dark(false);
  }
  log(`done as ${account.role}`);
};

export default flow;
