/**
 * Limits on guessing a PIN (#962): a stranger who types wrong PINs locks new
 * phones out of that username, and enough of them make every new phone of the
 * company wait, but the phone a person already uses still signs in.
 *
 * It leaves the passenger company refusing new devices for an hour, so run it
 * on a slot you take down afterwards.
 * Run: pnpm verify drive flow:pin-limits --role passenger-driver --lang fr
 */
import { randomBytes } from "node:crypto";
import { resolveAccount } from "../accounts.js";
import { signOutThroughNameMenu, type DriveScript } from "../browser.js";

const DEVICE_KEY = "routiq.device.v1";

const script: DriveScript = async (ctx) => {
  const { page, nav, quiet, shot, t, log } = ctx;
  const eric = resolveAccount("eric");

  const strangerTries = async (username: string) => {
    const response = await page.request.post(`${ctx.state.urls.api}/v1/auth/login`, {
      data: { workspaceSlug: eric.workspace, username, pin: "000000", deviceKey: randomBytes(32).toString("base64url") },
    });
    return ((await response.json()) as { error?: { code?: string } }).error?.code;
  };
  const signIn = async () => {
    await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(eric.workspace);
    await page.getByLabel(/^(Identifiant|Username)$/).fill(eric.username);
    await page.getByLabel(/^(Code PIN|PIN code)$/).fill(eric.pin);
    await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  };
  const refusedWith = async (text: string) => {
    await page.getByRole("alert").filter({ hasText: text }).waitFor({ timeout: 10_000 });
    await quiet();
  };
  const signsIn = async () => {
    await page.waitForURL((url) => url.pathname !== "/login", { timeout: 20_000 });
    await quiet();
  };

  ctx.expectRefusal({ status: 401, url: /\/v1\/auth\/login$/ });
  await nav("/");
  await quiet();
  const ownKey = await page.evaluate((key) => localStorage.getItem(key), DEVICE_KEY);
  if (ownKey === null) throw new Error(`the sign-in page kept no ${DEVICE_KEY}`);
  const useKey = (value: string | null) =>
    page.evaluate(([key, kept]) => {
      if (kept === null) localStorage.removeItem(key);
      else localStorage.setItem(key, kept);
    }, [DEVICE_KEY, value] as const);

  // 1. A stranger locks the username.
  await signOutThroughNameMenu(page);
  for (let i = 0; i < 5; i++) await strangerTries(eric.username);
  if ((await strangerTries(eric.username)) !== "AUTH_LOCKED") throw new Error("five wrong PINs did not lock the username");
  await useKey(null);
  await signIn();
  await refusedWith(t("Réessayez dans 15 minutes", "Try again in 15 minutes"));
  await shot("new-phone-locked", { caption: "After five wrong PINs from a stranger, a new phone waits 15 minutes" });

  // 2. The phone he already uses still opens.
  await useKey(ownKey);
  await signIn();
  await signsIn();
  log("the known phone signed in while the username was locked");
  await shot("known-phone-in", { caption: "The phone he already uses still signs in" });

  // 3. The stranger goes on with other names until the whole company makes new phones wait.
  await signOutThroughNameMenu(page);
  let tries = 0;
  while ((await strangerTries(`invented-${tries}`)) !== "AUTH_TOO_MANY_ATTEMPTS") {
    if (++tries > 40) throw new Error("the company never refused new devices");
  }
  log(`the company refused new devices after ${tries} more wrong tries`);
  await useKey(null);
  await signIn();
  await refusedWith(t("Trop de codes PIN incorrects", "Too many wrong PINs"));
  await shot("company-waits", { caption: "After 30 wrong tries in the company, every new phone waits; the message says a known phone still works" });

  await useKey(ownKey);
  await signIn();
  await signsIn();
  log("the known phone signed in while the company refused new devices");
};

export default script;
