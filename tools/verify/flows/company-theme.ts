import { PASSENGER_WORKSPACE } from "../accounts.js";
import type { DriveScript } from "../browser.js";

/**
 * The app's theme, chosen in Company settings and never asked on the Dashboard.
 * Each theme is tried, cancelled once, saved, and looked at on the Dashboard,
 * the trucks list and one truck, light and dark; a reload never paints another
 * theme first. It ends on ROUTIQ. Mutates the slot: the theme is saved.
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

  const notAsked = async () => expect((await picture("OCEAN").count()) === 0, "the Dashboard does not ask for a theme");

  await dashboard();
  log(`theme stored before this run: ${(await stored()) ?? "none"}`);
  await notAsked();
  await shot("dashboard", { caption: "The Dashboard opens on the figures, with no theme to choose" });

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
    await notAsked();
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
