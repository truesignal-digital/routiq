import { openSidebar, type DriveScript } from "../browser.js";

/**
 * The Dashboard's Overview is built from widgets (#770): ready-made
 * dashboards Company, Money and Fleet, switched by chips above the range. The
 * choice rides in the address (`?dashboard=money|fleet`, Company bare), next
 * to the range, and survives a trip to another tab. The cashier, the workshop
 * and the driver keep Home's tiles: no switcher. Read-only.
 * Run: pnpm verify drive flow:dashboard-switch --role director --lang en --reel
 *      (and --viewport 390x844; --role cashier for the roles without it)
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, account }) => {
  const switcher = page.getByRole("radiogroup", { name: t("Tableau de bord affiché", "Dashboard shown") });
  const overview = page.locator("[data-slot='dashboard-overview']");
  const present = async (slot: string) => (await page.locator(`[data-slot='${slot}']`).count()) > 0;

  await (await openSidebar(page)).getByRole("link", { name: t("Tableau de bord", "Dashboard"), exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await page.getByRole("heading", { level: 1, name: t("Tableau de bord", "Dashboard") }).waitFor();
  await quiet();

  if (!["DIRECTOR", "ADMIN", "FINANCE"].includes(account.role)) {
    if ((await switcher.count()) !== 0) throw new Error(`${account.role} sees the dashboard switcher`);
    await shot("no-switcher", { caption: "Roles without the Overview keep Home's tiles: no dashboards to switch" });
    return;
  }

  await switcher.waitFor();
  const names = await switcher.getByRole("radio").allTextContents();
  log(`dashboards: ${names.join(" | ")}`);
  if ((await overview.getAttribute("data-dashboard")) !== "company") throw new Error("Home does not open on Company");
  for (const slot of ["dashboard-why", "dashboard-todo-card", "dashboard-vehicles-card", "dashboard-coming-up"]) {
    if (!(await present(slot))) throw new Error(`Company is missing ${slot}`);
  }
  await shot("company", {
    caption: "Home opens on the Company dashboard, the Overview as before, with Company, Money and Fleet to switch between",
    highlight: switcher,
  });

  const twelveMonths = page.getByRole("radio", { name: t("12 derniers mois", "Last 12 months") });
  await twelveMonths.click();
  await page.waitForURL((url) => url.searchParams.get("range") === "12-months");
  // No wait for the new range to draw: the switcher reads the address as it is, so the range is kept.
  await switcher.getByRole("radio", { name: t("Finances", "Money") }).click();
  await page.waitForURL((url) => url.searchParams.get("dashboard") === "money" && url.searchParams.get("range") === "12-months");
  await quiet();
  if (await present("dashboard-todo-card")) throw new Error("Money shows To do");
  if (!(await present("dashboard-months"))) throw new Error("Money has no months chart");
  await shot("money", { caption: "Money: the summary, what changed, the months, profit by truck and by branch; the range is kept" });

  await switcher.getByRole("radio", { name: t("Flotte", "Fleet") }).click();
  await page.waitForURL((url) => url.searchParams.get("dashboard") === "fleet");
  await quiet();
  if ((await page.locator("[data-slot='metric-strip']").count()) !== 0) throw new Error("Fleet shows the money tiles");
  for (const slot of ["dashboard-todo-card", "dashboard-coming-up", "dashboard-vehicles-card"]) {
    if (!(await present(slot))) throw new Error(`Fleet is missing ${slot}`);
  }
  await shot("fleet", { caption: "Fleet: To do, Coming up and the trucks, no money summary" });

  const tabs = page.getByRole("navigation", { name: t("Sections du tableau de bord", "Dashboard sections") });
  await tabs.getByRole("tab", { name: new RegExp(`^${t("À faire", "To do")}`) }).click();
  await page.waitForURL((url) => url.pathname === "/to-do");
  await tabs.getByRole("tab", { name: new RegExp(`^${t("Vue d’ensemble", "Overview")}`) }).click();
  await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("dashboard") === "fleet");
  await quiet();
  if ((await overview.getAttribute("data-dashboard")) !== "fleet") throw new Error("coming back from To do lost the dashboard");
  await shot("fleet-kept", { caption: "Back from To do, the Overview is still on Fleet" });

  await switcher.getByRole("radio", { name: t("Entreprise", "Company") }).click();
  await page.waitForURL((url) => url.pathname === "/" && !url.searchParams.has("dashboard"));
  await quiet();
  await shot("company-again", { caption: "Company is the bare address again" });
};

export default flow;
