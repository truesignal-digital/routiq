/**
 * Session end (#743). A PIN reset revokes the cashier's token while she works;
 * the next reads end the session once, sign-in says so, and signing back in
 * returns her to her page. A different person lands on his own landing page,
 * not hers, and a deliberate sign-out keeps no page and shows no notice.
 *
 * Resets clarisse's PIN to 888888 (her seeded PIN, so other flows keep working)
 * and revokes her sessions; she then clears the choose-your-PIN request through
 * the API (keepSeededPin). Run it after the other flows of a batch.
 * Never reloads: the notice flag lives in memory. The dead token's 401s are held
 * from the reset until the click and handed over together (#809); that the app
 * ends the session once for them is pinned by `apps/web/src/auth/sign-out.test.tsx` (#781).
 * Run: pnpm verify drive flow:session-end --role cashier --lang en
 *      pnpm verify drive flow:session-end --role cashier --lang fr
 */
import { randomUUID } from "node:crypto";
import type { APIResponse, Page, Route } from "playwright-core";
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
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(account.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
}

async function storedSessions(page: Page): Promise<string> {
  return (await page.evaluate((key) => localStorage.getItem(key), SESSIONS_KEY)) ?? "";
}

/**
 * How many dead-token reads answer 401 is a race: the first 401 ends the
 * session and cancels the reads still in flight, the router may fire a page's
 * reads on hover, and the shell preloads the sidebar's screens in the
 * background (#497), which can meet the dead token before the flow clicks
 * anything. So the flow arms a gate before the revoke: from then on every 401
 * a page read gets is held until the click is done and `min` of them wait, and
 * then all are handed to the app at once. Several dead-token answers reach it,
 * and the session cannot end before the click, every run.
 */
function holdDeadTokenAnswers(page: Page) {
  type Held = { route: Route; response: APIResponse };
  type Gate = { min: number; held: Held[]; enough: Promise<void>; reached: () => void };
  let armed: Gate | undefined;
  const handler = async (route: Route): Promise<void> => {
    if (armed === undefined || route.request().url().includes("/v1/telemetry")) return route.continue().catch(() => undefined);
    const response = await route.fetch().catch(() => undefined);
    if (response === undefined) return route.abort().catch(() => undefined);
    const gate = armed;
    if (response.status() !== 401 || gate === undefined) return route.fulfill({ response }).catch(() => undefined);
    gate.held.push({ route, response });
    if (gate.held.length >= gate.min) gate.reached();
  };
  return {
    install: () => page.route("**/v1/**", handler),
    /** Holds every 401 a page read gets from now on, until `release`. */
    arm(min: number): Gate {
      let reached!: () => void;
      const enough = new Promise<void>((resolve) => (reached = resolve));
      armed = { min, held: [], enough, reached };
      return armed;
    },
    /** Runs `act`, waits until `min` answers are held, and hands them all to the app; returns how many. */
    async release(gate: Gate, act: () => Promise<void>): Promise<number> {
      try {
        await act();
        const enough = await Promise.race([gate.enough.then(() => true), page.waitForTimeout(15_000).then(() => false)]);
        if (!enough) throw new Error(`expected at least ${gate.min} reads answered 401 by the dead token, the page sent ${gate.held.length}`);
      } finally {
        armed = undefined;
        // One synchronous loop: every held answer is on its way before the app handles the first.
        for (const { route, response } of gate.held) void route.fulfill({ response }).catch(() => undefined);
      }
      return gate.held.length;
    },
  };
}
type DeadTokenHold = ReturnType<typeof holdDeadTokenAnswers>;

/** Clicks a sidebar link whose page reads now answer 401, releases the held 401s, and waits for sign-in. */
async function readWithDeadToken(page: Page, hold: DeadTokenHold, gate: ReturnType<DeadTokenHold["arm"]>, link: string | RegExp): Promise<number> {
  const sidebar = await openSidebar(page);
  const held = await hold.release(gate, () => sidebar.getByRole("link", { name: link, exact: true }).click());
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
  // Let every read still in flight answer, so a second move to sign-in would show up in the count.
  await page.waitForTimeout(1_500);
  return held;
}

/** Counts writes to the stored sessions from now on: ending a session writes them once. */
async function countSessionWrites(page: Page): Promise<() => Promise<number>> {
  await page.evaluate((key) => {
    const w = window as unknown as { __sessionWrites?: number };
    if (w.__sessionWrites === undefined) {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
        if (k === key) w.__sessionWrites = (w.__sessionWrites ?? 0) + 1;
        setItem.call(this, k, v);
      };
    }
    w.__sessionWrites = 0;
  }, SESSIONS_KEY);
  return () => page.evaluate(() => (window as unknown as { __sessionWrites?: number }).__sessionWrites ?? 0);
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
  const hold = holdDeadTokenAnswers(page);
  await hold.install();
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
  const firstGate = hold.arm(2);
  await revokeCashier(ctx, adminToken);
  // From here the dead token's reads answer 401 on purpose.
  ctx.expectRefusal({ status: 401, url: /\/v1\// });
  movesToLogin = 0;
  refusals401 = 0;
  const sessionWrites = await countSessionWrites(page);
  // Trucks has not been opened yet, so it sends several fresh reads with the dead token; all their 401s reach the app.
  const held = await readWithDeadToken(page, hold, firstGate, /^(Camions|Trucks)$/);
  // `held` is how many 401s the page was handed (at least 2, or the gate threw); the browser reports fewer when the
  // first one's session end cancels the rest before their answers land, so `refusals401` is logged, not asserted.
  if (movesToLogin !== 1) throw new Error(`expected exactly one move to /login after ${held} 401 answers, saw ${movesToLogin}`);
  const writes = await sessionWrites();
  if (writes !== 1) throw new Error(`expected the session to end once (one write of ${SESSIONS_KEY}) after ${held} 401 answers, saw ${writes}`);
  if ((await storedSessions(page)).includes(cashierToken)) throw new Error(`${SESSIONS_KEY} still holds the revoked token`);
  const toasts = await page.locator("[data-slot='toast']").count();
  if (toasts !== 0) throw new Error(`${toasts} toast(s) on the sign-in screen after the session ended`);
  const noticeText = page.getByText(notice, { exact: true });
  await noticeText.waitFor({ state: "visible", timeout: 5_000 });
  const redirect = new URL(page.url()).searchParams.get("redirect");
  log(`${held} reads answered 401 together (${refusals401} reported by the browser before the rest were cancelled), the session ended once (${writes} write of ${SESSIONS_KEY}), one move to /login (redirect=${redirect ?? "none"}), revoked token gone from ${SESSIONS_KEY}, no toast, notice "${notice}"`);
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
  const secondGate = hold.arm(1);
  await revokeCashier(ctx, adminToken);
  movesToLogin = 0;
  refusals401 = 0;
  // Money, not the Dashboard: Home forwards the technician to his own landing anyway, so it could not show a wrong return.
  const secondHeld = await readWithDeadToken(page, hold, secondGate, t("Argent", "Money"));
  if (movesToLogin !== 1) throw new Error(`second kill: expected exactly one move to /login after ${secondHeld} 401 answers, saw ${movesToLogin}`);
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
