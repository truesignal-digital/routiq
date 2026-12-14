/**
 * PIN sign-in for go-live (owner decision 2026-12-14): a member chooses their
 * own PIN at first sign-in and after an Administrator's reset, can change it
 * from My settings, and signing out ends the session on the server.
 *
 * Patrice (driver, Yaoundé) is reset to his seeded PIN 444444, chooses 905173
 * on the page sign-in sends him to, then changes it back to 444444 from My
 * settings, so other flows still sign in with the seeded PIN.
 * Run: pnpm verify drive flow:choose-pin --role admin --lang en
 */
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { resolveAccount } from "../accounts.js";
import { signOutThroughNameMenu, type DriveContext, type DriveScript } from "../browser.js";

const SUBJECT = "patrice";
const CHOSEN = "905173";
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

/** What an Administrator does when someone forgot their PIN: reset-member-pin, the seeded PIN again. */
async function resetSubject(ctx: DriveContext): Promise<void> {
  const subject = resolveAccount(SUBJECT);
  const adminToken = await apiToken(ctx, "admin");
  const members = await ctx.page.request.get(`${ctx.state.urls.api}/v1/members`, { headers: { authorization: `Bearer ${adminToken}` } });
  const list = (await members.json()) as { items: { principalId: string; username: string }[] };
  const target = list.items.find((m) => m.username === subject.username);
  if (target === undefined) throw new Error(`GET /v1/members has no ${subject.username}`);
  const commandId = randomUUID();
  const response = await ctx.page.request.post(`${ctx.state.urls.api}/v1/commands/reset-member-pin`, {
    headers: { authorization: `Bearer ${adminToken}` },
    data: {
      version: 1,
      envelope: { commandId, idempotencyKey: `verify-choose-pin-${commandId}`, origin: "HUMAN_UI" },
      payload: { principalId: target.principalId, pin: subject.pin },
    },
  });
  if (!response.ok()) throw new Error(`reset-member-pin answered ${response.status()}: ${await response.text()}`);
  ctx.log(`admin reset ${subject.username}'s PIN to the seeded one (command ${commandId})`);
}

async function activeToken(page: Page): Promise<string> {
  const raw = (await page.evaluate((key) => localStorage.getItem(key), SESSIONS_KEY)) ?? "{}";
  const state = JSON.parse(raw) as { activeKey?: string; sessions?: Record<string, { token: string }> };
  const token = state.activeKey === undefined ? undefined : state.sessions?.[state.activeKey]?.token;
  if (token === undefined) throw new Error(`${SESSIONS_KEY} holds no active session`);
  return token;
}

async function fillPins(ctx: DriveContext, current: string, next: string): Promise<void> {
  const { page, t } = ctx;
  await page.getByLabel(t("Code PIN actuel", "Current PIN"), { exact: true }).fill(current);
  await page.getByLabel(t("Nouveau code PIN", "New PIN"), { exact: true }).fill(next);
  await page.getByLabel(t("Nouveau code PIN, encore une fois", "New PIN again"), { exact: true }).fill(next);
}

const script: DriveScript = async (ctx) => {
  const { page, nav, quiet, shot, t, log } = ctx;
  const subject = resolveAccount(SUBJECT);
  await nav("/");
  await quiet();

  // 1. Signing out ends the session on the server, not only on this device.
  const adminBrowserToken = await activeToken(page);
  await signOutThroughNameMenu(page);
  const after = await page.request.get(`${ctx.state.urls.api}/v1/me`, { headers: { authorization: `Bearer ${adminBrowserToken}` } });
  if (after.status() !== 401) throw new Error(`the signed-out token still opens /v1/me (${after.status()})`);
  log("sign-out: the token this browser held now answers 401 on /v1/me");
  await shot("signed-out", { caption: "Signing out ends the session on the server: the token the phone held no longer opens anything" });

  // 2. An Administrator resets Patrice's PIN; at sign-in he is asked for his own.
  await resetSubject(ctx);
  await page.getByLabel(/^(Espace de travail|Workspace)$/).fill(subject.workspace);
  await page.getByLabel(/^(Nom d'utilisateur|Username)$/).fill(subject.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(subject.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/choose-pin", { timeout: 20_000 });
  await page.getByLabel(t("Code PIN actuel", "Current PIN"), { exact: true }).waitFor();
  log(`${subject.username} signed in with the PIN the administrator set and landed on /choose-pin`);
  await shot("choose-pin", { caption: "After an administrator's reset, sign-in asks Patrice to choose his own PIN before anything else" });

  // Nothing else opens until he does: Home sends him straight back.
  await nav("/");
  await page.waitForURL((url) => url.pathname === "/choose-pin", { timeout: 15_000 });
  const refused = await page.request.get(`${ctx.state.urls.api}/v1/branches`, {
    headers: { authorization: `Bearer ${await activeToken(page)}` },
  });
  const refusedBody = (await refused.json()) as { error?: { code?: string } };
  if (refused.status() !== 403 || refusedBody.error?.code !== "PIN_CHANGE_REQUIRED") {
    throw new Error(`a read before choosing a PIN answered ${refused.status()} ${JSON.stringify(refusedBody)}`);
  }
  log("Home sent him back to /choose-pin; GET /v1/branches answered 403 PIN_CHANGE_REQUIRED");

  // 3. He chooses his own and is in.
  await fillPins(ctx, subject.pin, CHOSEN);
  await shot("choose-pin-filled", { caption: "He types the PIN he was given, then his own twice" });
  await page.getByRole("button", { name: t("Changer le code", "Change PIN"), exact: true }).click();
  await page.waitForURL((url) => url.pathname !== "/choose-pin", { timeout: 20_000 });
  await quiet();
  log(`chose his own PIN and landed on ${new URL(page.url()).pathname}`);
  await shot("in-after-choosing", { caption: "With his own PIN chosen, Patrice is in the app" });

  // 4. Change my PIN from My settings: back to the seeded PIN for the other flows.
  await nav("/my-settings");
  await quiet();
  await page.getByRole("button", { name: t("Changer mon code PIN", "Change my PIN"), exact: true }).click();
  await fillPins(ctx, CHOSEN, subject.pin);
  await shot("change-my-pin", { caption: "My settings, Change my PIN: the current PIN, then the new one twice" });
  await page.getByRole("button", { name: t("Changer le code", "Change PIN"), exact: true }).click();
  const toast = page.locator("[data-slot='toast']").filter({ hasText: t("Code PIN changé", "PIN changed") });
  await toast.first().waitFor({ timeout: 10_000 });
  await quiet();
  const old = await page.request.post(`${ctx.state.urls.api}/v1/auth/login`, {
    data: { workspaceSlug: subject.workspace, username: subject.username, pin: CHOSEN },
  });
  if (old.status() !== 401) throw new Error(`the PIN he replaced still signs in (${old.status()})`);
  log("changed back to the seeded PIN from My settings; the replaced PIN no longer signs in");
  await shot("pin-changed", { caption: "PIN changed: the old one no longer signs in" });
};

export default script;
