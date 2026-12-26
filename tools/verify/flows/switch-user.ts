import { signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { resolveAccount } from "../accounts.js";

/**
 * Role switching: sign out of the current account and sign in as the cashier,
 * who approves nothing, so their first page starts with Action and has no To do.
 * Run: pnpm verify drive flow:switch-user --role director --lang en
 */
const flow: DriveScript = async ({ page, shot, quiet, log, apiGet }) => {
  const viewer = resolveAccount("cashier");
  await page.getByRole("navigation", { name: "Navigation" }).waitFor();
  await signOutThroughNameMenu(page);
  await page.waitForURL((url) => url.pathname === "/login");
  await shot("signed-out", { caption: "Signed out: back on the sign-in screen" });

  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(viewer.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(viewer.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(viewer.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await page.getByRole("heading", { name: /^(Que voulez-vous faire \?|What do you want to do\?)$/ }).waitFor();
  await quiet();
  await shot(`home-as-${viewer.username}`, { caption: `Signed in again as ${viewer.username}, with that role's Home` });
  if ((await page.locator('[data-slot="money-todo"]').count()) !== 0) throw new Error("the cashier sees what waits for approval");

  const me = await apiGet("/v1/me");
  const role = (me.body as { role?: string }).role;
  if (me.status !== 200 || role !== viewer.role) throw new Error(`GET /v1/me → ${me.status} ${role ?? ""}`);
  log(`api cross-check: GET /v1/me as the new session → role ${role}`);
};

export default flow;
