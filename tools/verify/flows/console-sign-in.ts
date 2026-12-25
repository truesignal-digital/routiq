/**
 * Our own staff's sign-in to the Console (#364, ADR-0020): the one-time link
 * from the server, a password, an authenticator code, the landing page, and
 * what is refused.
 *
 * The flow plays the authenticator app: it reads the key off the page, as a
 * person without a camera would. It creates the account "awa" and closes it
 * at the end, so it can run again.
 *
 * Needs `pnpm verify up --console`. `--role` only decides who signs in to the
 * company app first, which this flow leaves at once.
 * Run: pnpm verify drive flow:console-sign-in --lang en --reel
 */
import { totpCode, totpStep } from "../../../apps/api/src/auth/totp.js";
import { DEMO_ACCOUNTS } from "../accounts.js";
import type { DriveScript } from "../browser.js";
import { runOperatorCommand } from "../stack.js";

const USERNAME = "awa";
const PASSWORD = "trois camions bleus a Douala";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

function check(holds: boolean, what: string): void {
  if (!holds) throw new Error(what);
}

const consoleSignIn: DriveScript = async ({ page, state, lang, t, shot, log, expectRefusal }) => {
  const url = state.console?.url;
  if (url === undefined) throw new Error("this slot has no Console: pnpm verify up --console");
  const button = (fr: string, en: string) => page.getByRole("button", { name: t(fr, en), exact: true });
  const heading = (fr: string, en: string) => page.getByRole("heading", { name: t(fr, en), exact: true });
  const field = (fr: string, en: string) => page.getByLabel(t(fr, en), { exact: true });
  const code = field("Code à six chiffres", "Six-digit code");
  const phone = (page.viewportSize()?.width ?? 0) < 768;
  // Asked by every page of someone who is not signed in.
  expectRefusal({ status: 401, url: /\/v1\/session$/ });

  try {
    runOperatorCommand(state, "disable", "--username", USERNAME);
    log("closed the account an earlier run left open");
  } catch {
    // The usual case: there is none.
  }
  const created = runOperatorCommand(state, "create", "--username", USERNAME, "--name", "Awa");
  const link = created.split("\n").find((line) => line.startsWith(`${url}/setup#`));
  if (link === undefined) throw new Error(`operator create printed no link: ${created}`);

  await page.goto(link);
  // Like the company app, it starts in French until this device chooses otherwise.
  if (lang === "en") await page.getByRole("button", { name: "English", exact: true }).click();
  await heading("Bonjour Awa", "Hello Awa").waitFor();
  check(!page.url().includes("#"), `the link is still in the address: ${page.url()}`);
  log("the one-time link opened, and left the address bar");
  await shot("setup password", { caption: "The one-time link from our server opens on choosing a password" });

  await field("Nouveau mot de passe", "New password").fill(PASSWORD);
  await field("Confirmez le mot de passe", "Confirm the password").fill(PASSWORD);
  await button("Continuer", "Continue").click();
  await heading("Associez votre téléphone", "Link your phone").waitFor();
  const shown = await page.locator('[translate="no"]').innerText();
  const secret = fromBase32(shown.replace(/\s/g, ""));
  check(secret.length === 20, `the key on the page is ${secret.length} bytes, expected 20`);
  await shot("setup phone", { caption: "Then the phone's authenticator app scans this code", highlight: page.getByRole("img") });

  let step = totpStep(new Date());
  await code.fill(totpCode(secret, step));
  await button("Terminer et ouvrir la console", "Finish and open the console").click();
  await heading("Bonjour Awa", "Hello Awa").waitFor();
  const landing = await page.locator("body").innerText();
  for (const { workspace } of DEMO_ACCOUNTS) check(!landing.includes(workspace), `the landing page names the company ${workspace}`);
  await shot("home", { caption: "Signed in to our own console. No company's information is on this page" });

  const cookie = (await page.context().cookies(url)).find(({ name }) => name === "__Host-routiq-console");
  check(cookie !== undefined && cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict", `the session cookie is ${JSON.stringify({ ...cookie, value: "…" })}`);
  const stored = await page.evaluate(() => JSON.stringify({ ...window.localStorage, ...window.sessionStorage }));
  check(!stored.includes(cookie?.value ?? "missing"), "the page's own storage holds the session");
  log("the session is in a cookie that the page itself cannot read");

  if (phone) {
    await button("Ouvrir le menu", "Open the menu").click();
    // The menu slides and fades in; a picture taken before it finishes shows an almost empty panel.
    await page
      .getByRole("dialog")
      .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await button("Se déconnecter", "Sign out").click({ trial: true });
    await shot("menu", { caption: "On a phone, the same menu opens from the left" });
  }
  await button("Se déconnecter", "Sign out").click();
  await heading("Connexion", "Sign in").waitFor();
  await page.goto(`${url}/`);
  await heading("Connexion", "Sign in").waitFor();
  log("after signing out, the home address leads back to sign-in");

  expectRefusal({ status: 401, url: /\/v1\/sign-in\/(password|code)$/ });
  const password = field("Mot de passe", "Password");
  await field("Nom d'utilisateur", "Username").fill(USERNAME);
  await password.fill("pas le bon mot de passe");
  await button("Continuer", "Continue").click();
  await page.getByText(t("Connexion refusée", "Sign-in refused")).waitFor();
  await shot("password refused", { caption: "A wrong password is refused, without saying which part was wrong", highlight: page.getByRole("alert") });

  await password.fill(PASSWORD);
  await button("Continuer", "Continue").click();
  await heading("Code de vérification", "Verification code").waitFor();
  check((await page.request.get(`${url}/v1/session`)).status() === 401, "the password alone opened a session");
  // The code that finished the setup: right, and already used.
  await code.fill(totpCode(secret, step));
  await button("Se connecter", "Sign in").click();
  await page.getByText(t("Code refusé", "Code refused")).waitFor();
  await shot("code refused", { caption: "The password alone opens nothing, and a code that was already used is refused", highlight: page.getByRole("alert") });

  step = Math.max(step + 1, totpStep(new Date()));
  await code.fill(totpCode(secret, step));
  await button("Se connecter", "Sign in").click();
  await heading("Bonjour Awa", "Hello Awa").waitFor();
  await shot("signed in again", { caption: "The next code opens the console" });

  expectRefusal({ status: 410, url: /\/v1\/setup\/open$/ });
  await page.goto(link);
  await heading("Ce lien ne fonctionne plus", "This link no longer works").waitFor();
  await shot("link used", { caption: "The same link a second time no longer works" });

  await page.goto(`${url}/`);
  await heading("Bonjour Awa", "Hello Awa").waitFor();
  runOperatorCommand(state, "disable", "--username", USERNAME);
  await page.reload();
  await heading("Connexion", "Sign in").waitFor();
  log("closing the account on the server ended its session at once");
  await shot("account closed", { caption: "Closing the account on our server ends its session at once" });
};

export default consoleSignIn;
