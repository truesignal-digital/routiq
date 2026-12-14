/**
 * Session end (#743). A PIN reset revokes the cashier's token while she works;
 * the next reads end the session once, sign-in says so, and signing back in
 * returns her to her page. A different person lands on his own landing page,
 * not hers, and a deliberate sign-out keeps no page and shows no notice.
 *
 * Resets clarisse's PIN to 888888 (her seeded PIN, so other flows keep working)
 * and revokes her sessions; she then clears the choose-your-PIN request through
 * the API (keepSeededPin). Run it after the other flows of a batch.
 * Never reloads: the notice flag lives in memory.
 * Run: pnpm verify drive flow:session-end --role cashier --lang en
 *      pnpm verify drive flow:session-end --role cashier --lang fr
 */
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { openSidebar, signOutThroughNameMenu, type DriveContext, type DriveScript } from "../browser.js";

const SESSIONS_KEY = "routiq.sessions.v1";

async function apiToken(ctx: DriveContext, role: string): Promise<string> {
  const account = resolveAccount(role);
  const response = await ctx.page.request.post(`${ctx.state.urls.api}/v1/auth/login`, {
    data: { workspaceSlug: account.workspace, username: account.username, pin: account.pin },
  });
  const body = (await response.json()) as { token?: string };
  if (response.status() !== 200 || body.token === undefined) throw new Error(`login as ${account.username} answered ${response.status()}`);
  return body.token;
}

/** An administrator resets the cashier's PIN, which revokes every session she holds. */
async function revokeCashier(ctx: DriveContext, adminToken: string): Promise<void> {
  const cashier = resolveAccount("cashier");
  const members = await ctx.page.request.get(`${ctx.state.urls.api}/v1/members`, { headers: { authorization: `Bearer ${adminToken}` } });
  const list = (await members.json()) as { items: { principalId: string; username: string }[] };
  const target = list.items.find((m) => m.username === cashier.username);
  if (target === undefined) throw new Error(`GET /v1/members has no ${cashier.username}`);
  const commandId = randomUUID();
  const response = await ctx.page.request.post(`${ctx.state.urls.api}/v1/commands/reset-member-pin`, {
    headers: { authorization: `Bearer ${adminToken}` },
    data: {
      version: 1,
      envelope: { commandId, idempotencyKey: `verify-session-end-${commandId}`, origin: "HUMAN_UI" },
      payload: { principalId: target.principalId, pin: cashier.pin },
    },
  });
  if (!response.ok()) throw new Error(`reset-member-pin answered ${response.status()}: ${await response.text()}`);
  ctx.log(`admin reset ${cashier.username}'s PIN (command ${commandId}); her sessions are revoked`);
  await keepSeededPin(ctx, "cashier");
}

/**
 * A reset makes the member choose their own PIN at the next sign-in. This flow
 * is about the session ending, not that page, so the member does it through
 * the API: away from the seeded PIN and back, which clears the request and
 * leaves the PIN other flows sign in with.
 */
async function keepSeededPin(ctx: DriveContext, role: string): Promise<void> {
  const account = resolveAccount(role);
  const token = await apiToken(ctx, role);
  const away = account.pin === "905173" ? "905174" : "905173";
  for (const [currentPin, newPin] of [[account.pin, away], [away, account.pin]] as const) {
    const commandId = randomUUID();
    const response = await ctx.page.request.post(`${ctx.state.urls.api}/v1/commands/change-my-pin`, {
      headers: { authorization: `Bearer ${token}` },
      data: {
        version: 1,
        envelope: { commandId, idempotencyKey: `verify-session-end-${commandId}`, origin: "HUMAN_UI" },
        payload: { currentPin, newPin },
      },
    });
    if (!response.ok()) throw new Error(`change-my-pin answered ${response.status()}: ${await response.text()}`);
  }
  ctx.log(`${account.username} chose her own PIN through the API and is back on the seeded one`);
}

async function signIn(page: Page, role: string): Promise<void> {
  const account = resolveAccount(role);
  await page.getByLabel(/^(Espace de travail|Workspace)$/).fill(account.workspace);
  await page.getByLabel(/^(Nom d'utilisateur|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
}

async function storedSessions(page: Page): Promise<string> {
  return (await page.evaluate((key) => localStorage.getItem(key), SESSIONS_KEY)) ?? "";
}

/** Clicks a sidebar link whose page reads now answer 401, and waits for sign-in. */
async function readWithDeadToken(page: Page, link: string | RegExp): Promise<void> {
  const sidebar = await openSidebar(page);
  await sidebar.getByRole("link", { name: link, exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
  // Let every read still in flight answer, so a second sign-out would show up in the count.
  await page.waitForTimeout(1_500);
}

const script: DriveScript = async (ctx) => {
  const { page, nav, quiet, shot, t, log } = ctx;
  const notice = t("Votre session est terminée. Reconnectez-vous.", "Your session has ended. Sign in again.");

  let movesToLogin = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && new URL(frame.url()).pathname === "/login") movesToLogin += 1;
  });
  let refusals401 = 0;
  page.on("response", (response) => {
    if (response.status() === 401 && new URL(response.url()).pathname.startsWith("/v1/")) refusals401 += 1;
  });
  let cashierToken: string | undefined;
  page.on("request", (request) => {
    const auth = request.headers()["authorization"];
    if (cashierToken === undefined && auth?.startsWith("Bearer ") && request.url().includes("/v1/")) cashierToken = auth.slice(7);
  });

  await nav("/finance/entries");
  await quiet();
  if (cashierToken === undefined) throw new Error("no authorised /v1 request seen on /finance/entries");
  if (!(await storedSessions(page)).includes(cashierToken)) throw new Error(`${SESSIONS_KEY} does not hold the cashier's token before the kill`);

  const adminToken = await apiToken(ctx, "admin");
  await revokeCashier(ctx, adminToken);
  // From here the dead token's reads answer 401 on purpose.
  ctx.expectRefusal({ status: 401, url: /\/v1\// });
  movesToLogin = 0;
  refusals401 = 0;
  // Trucks has not been opened yet, so it sends several fresh reads at once with the dead token.
  await readWithDeadToken(page, /^(Camions|Trucks)$/);
  if (refusals401 < 2) throw new Error(`expected several reads answered 401 by the dead token, saw ${refusals401}`);
  if (movesToLogin !== 1) throw new Error(`expected exactly one move to /login after ${refusals401} 401 answers, saw ${movesToLogin}`);
  if ((await storedSessions(page)).includes(cashierToken)) throw new Error(`${SESSIONS_KEY} still holds the revoked token`);
  const toasts = await page.locator("[data-slot='toast']").count();
  if (toasts !== 0) throw new Error(`${toasts} toast(s) on the sign-in screen after the session ended`);
  const noticeText = page.getByText(notice, { exact: true });
  await noticeText.waitFor({ state: "visible", timeout: 5_000 });
  const redirect = new URL(page.url()).searchParams.get("redirect");
  log(`${refusals401} reads answered 401, one move to /login (redirect=${redirect ?? "none"}), revoked token gone from ${SESSIONS_KEY}, no toast, notice "${notice}"`);
  await shot("session-ended-notice", { caption: "The revoked session ends once and sign-in says the session has ended", highlight: noticeText });

  // The same person signs back in and returns to her page: Trucks › Overview, where the 401 met her.
  if (redirect !== "/assets") throw new Error(`sign-in keeps ${redirect ?? "no page"} to return to, expected /assets`);
  await signIn(page, "cashier");
  const back = new URL(page.url()).pathname;
  if (back !== "/assets") throw new Error(`clarisse signed back in to ${back}, expected /assets`);
  await quiet();
  log(`clarisse signed back in to ${back}`);
  await shot("back-on-trucks", { caption: "The cashier signs back in and is on Trucks, the page she was on when her session ended" });

  // Killed again, but someone else signs in: Home, not her page.
  await revokeCashier(ctx, adminToken);
  movesToLogin = 0;
  refusals401 = 0;
  // Money, not the Dashboard: Home forwards the technician to his own landing anyway, so it could not show a wrong return.
  await readWithDeadToken(page, t("Argent", "Money"));
  if (refusals401 < 1) throw new Error("second kill: no read answered 401");
  if (movesToLogin !== 1) throw new Error(`second kill: expected exactly one move to /login after ${refusals401} 401 answers, saw ${movesToLogin}`);
  await page.getByText(notice, { exact: true }).waitFor({ state: "visible", timeout: 5_000 });
  const secondRedirect = new URL(page.url()).searchParams.get("redirect");
  if (secondRedirect === null) throw new Error("second kill: sign-in keeps no page, so the next check cannot tell a different person from the same one");
  await signIn(page, "technician");
  // The technician's Home forwards to his own landing once /v1/me answers; read the address after that settles.
  await quiet();
  const other = new URL(page.url()).pathname;
  if (other === new URL(secondRedirect, page.url()).pathname) throw new Error(`herve signed in after clarisse's session ended and landed on her page ${other}`);
  const landing = (await page.getByRole("heading", { level: 1 }).first().textContent())?.trim() ?? other;
  log(`herve signed in after the second kill and landed on ${other} ("${landing}"), not clarisse's ${secondRedirect}`);
  await shot("other-person-landing", { caption: `Her session ended on Money; Hervé the technician signs in instead and is on ${landing}, his own page, not Money` });

  // A deliberate sign-out keeps no page and says nothing about an ended session.
  await signOutThroughNameMenu(page);
  const afterSignOut = new URL(page.url());
  if (afterSignOut.searchParams.has("redirect")) throw new Error(`deliberate sign-out kept a page: ${afterSignOut.href}`);
  if ((await page.getByText(notice, { exact: true }).count()) !== 0) throw new Error("deliberate sign-out shows the session-ended notice");
  await shot("deliberate-sign-out", { caption: "After a deliberate sign-out the sign-in page keeps no page to return to and shows no session notice" });
  await signIn(page, "technician");
  await quiet();
  const home = new URL(page.url()).pathname;
  if (home !== other) throw new Error(`herve's own landing is ${home}, yet after clarisse's session ended he landed on ${other}`);
  log(`deliberate sign-out: no redirect, no notice; signing in again lands on ${home}, the same landing as after the kill`);
  await nav("/");
  await quiet();
};

export default script;
