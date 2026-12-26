/**
 * The companies and one company's modules in our own Console (#366, ADR-0020):
 * the list, a switch that another module holds, a reason asked for, the change
 * read back and in the history, the module appearing in the company's own app,
 * then switched off again.
 *
 * It turns Stock on and off again for Littoral Voyages, the demo company that
 * starts without it, and leaves the modules as it found them. It creates the
 * account "awa" and closes it at the end.
 *
 * Needs `pnpm verify up --console`, and a `--role` of that company, whose own
 * app the flow opens to look for the module.
 * Run: pnpm verify drive flow:console-companies --role passenger-director --lang en --reel
 */
import { PASSENGER_WORKSPACE } from "../accounts.js";
import type { DriveScript } from "../browser.js";
import { openSidebar } from "../browser.js";
import { OPERATOR, check, closeOperator, consoleUrl, createOperator, setUpOperator } from "../operator.js";

const COMPANY = "Littoral Voyages";
const SLUG = PASSENGER_WORKSPACE;

const consoleCompanies: DriveScript = async (ctx) => {
  const { page, state, t, shot, log, quiet, apiGet, expectRefusal } = ctx;
  const url = consoleUrl(ctx);
  // Asked by every page of someone who is not signed in.
  expectRefusal({ status: 401, url: /\/v1\/session$/ });

  // `apiGet` uses the company session kept by the open page, so ask only while the company app is open.
  const me = async () => (await apiGet("/v1/me")).body as { workspaceName: string; enabledModules: string[] };
  const stock = async () => (await me()).enabledModules.includes("INVENTORY");
  check((await me()).workspaceName === COMPANY, `precondition: sign in to ${COMPANY} with --role passenger-director`);
  check(!(await stock()), `precondition: Stock is already on for ${SLUG}; pnpm verify up --reseed`);
  const stockRow = async () => (await openSidebar(page)).getByText("Stock", { exact: true });
  check((await (await stockRow()).count()) === 0, "the company's menu shows Stock while it is off");
  await shot("company app before", { caption: "The company's own app today: no Stock in the menu" });

  await setUpOperator(ctx, createOperator(ctx));
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: COMPANY, exact: true }) });
  await row.waitFor();
  await quiet();
  await shot("companies", { caption: "Our console lists every company: its type, the modules that are on, its agencies" });

  await row.getByRole("link").click();
  await page.getByRole("heading", { level: 1, name: COMPANY, exact: true }).waitFor();
  const toggle = (fr: string, en: string) => page.getByRole("switch", { name: t(fr, en), exact: true });
  const card = page.getByRole("region", { name: "Modules", exact: true });
  await toggle("Stock", "Stock").waitFor();
  await quiet();
  await shot("company", { caption: "One company: its modules, its agencies, and what our team changed. No price, no people, no trips" });

  const held = page.getByRole("listitem").filter({ has: toggle("Achats", "Purchasing") });
  check(await toggle("Achats", "Purchasing").isDisabled(), "Purchasing can be switched on while Stock is off");
  await held.getByText(t("Activez d'abord Stock", "Turn on Stock first")).waitFor();
  await shot("held", { caption: "Purchasing cannot be turned on yet, and the page says what to do first", highlight: held });

  await toggle("Stock", "Stock").click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const confirm = dialog.getByRole("button", { name: t("Activer Stock", "Turn on Stock"), exact: true });
  await confirm.click();
  await dialog.getByText(t("Ce champ est obligatoire.", "This field is required.")).waitFor();
  await shot("reason asked", { caption: "Every switch needs a reason, kept in the company's own history", highlight: dialog });
  await dialog.getByRole("textbox").fill(t("Demande du directeur, pour suivre les pièces", "Their director asked, to follow parts"));
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  const recorded = card.getByText(t("Enregistré", "Recorded"));
  await recorded.waitFor();
  check((await toggle("Stock", "Stock").getAttribute("aria-checked")) === "true", "the switch still reads off");
  check(await toggle("Achats", "Purchasing").isEnabled(), "Purchasing is still held after Stock was turned on");
  await shot("recorded", { caption: "The page read the change back from the server: who turned it on, and when", highlight: page.getByRole("listitem").filter({ has: toggle("Stock", "Stock") }) });
  const history = page.getByRole("region", { name: t("Historique", "History"), exact: true });
  await history.getByText(t("Module Stock activé", "Stock turned on")).first().waitFor();
  await shot("history", { caption: "The change is in the history, with its reason", highlight: history });

  await page.goto(state.urls.web);
  check(await stock(), "GET /v1/me of the company does not name INVENTORY");
  await quiet();
  const menuEntry = (await stockRow()).first();
  await menuEntry.waitFor();
  await shot("company app after", { caption: "The company's own app now has Stock in its menu", highlight: menuEntry });

  const setup = (await page.request.get(`${url}/v1/workspaces/${SLUG}`)).json() as Promise<Record<string, unknown>>;
  check(Object.keys(await setup).sort().join() === "branches,createdAt,modules,name,presets,slug", "the Console's read of a company carries another field");

  await page.goto(`${url}/companies/${SLUG}`);
  await toggle("Stock", "Stock").click();
  await dialog.getByRole("textbox").fill(t("Fin de l'essai", "The trial is over"));
  await quiet();
  await shot("turn off", { caption: "Turning it off says what happens: it disappears, and its data is kept", highlight: dialog });
  await dialog.getByRole("button", { name: t("Désactiver Stock", "Turn off Stock"), exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await recorded.waitFor();
  check((await toggle("Stock", "Stock").getAttribute("aria-checked")) === "false", "the switch still reads on");
  await shot("off again", { caption: "Off again, and both changes stay in the history" });

  expectRefusal({ status: 404, url: /\/v1\/workspaces\/personne/ });
  await page.goto(`${url}/companies/personne`);
  await page.getByRole("heading", { name: t("Entreprise introuvable", "Company not found"), exact: true }).waitFor();
  await shot("unknown", { caption: "An address with an unknown company says so" });

  await page.goto(state.urls.web);
  check(!(await stock()), "GET /v1/me of the company still names INVENTORY");

  closeOperator(ctx);
  log(`closed the account ${OPERATOR.username}`);
};

export default consoleCompanies;
