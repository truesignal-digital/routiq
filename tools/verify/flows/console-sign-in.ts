/**
 * Our own staff's sign-in to the Console (#364, ADR-0020): the one-time link
 * from the server, a password, an authenticator code, the list of companies it
 * opens on, and what is refused.
 *
 * It creates the account "awa" and closes it at the end, so it can run again.
 *
 * Needs `pnpm verify up --console`. `--role` only decides who signs in to the
 * company app first, which this flow leaves at once.
 * Run: pnpm verify drive flow:console-sign-in --lang en --reel
 */
import { totpCode, totpStep } from "../../../apps/api/src/auth/totp.js";
import type { DriveScript } from "../browser.js";
import { OPERATOR, check, closeOperator, consoleUrl, createOperator, setUpOperator } from "../operator.js";

const consoleSignIn: DriveScript = async (ctx) => {
  const { page, t, shot, log, expectRefusal } = ctx;
  const url = consoleUrl(ctx);
  const button = (fr: string, en: string) => page.getByRole("button", { name: t(fr, en), exact: true });
  const heading = (fr: string, en: string) => page.getByRole("heading", { name: t(fr, en), exact: true });
  const field = (fr: string, en: string) => page.getByLabel(t(fr, en), { exact: true });
  const code = field("Code à six chiffres", "Six-digit code");
  const phone = (page.viewportSize()?.width ?? 0) < 768;
  // Asked by every page of someone who is not signed in.
  expectRefusal({ status: 401, url: /\/v1\/session$/ });

  const link = createOperator(ctx);
  const { secret, step: used } = await setUpOperator(ctx, link, {
    onPassword: () => shot("setup password", { caption: "The one-time link from our server opens on choosing a password" }),
    onPhone: () => shot("setup phone", { caption: "Then the phone's authenticator app scans this code", highlight: page.getByRole("img") }),
  });
  await page.getByRole("link", { name: "Transports Ngwa", exact: true }).waitFor();
  await shot("companies", { caption: "Signed in to our own console, on the list of companies" });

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
  await field("Nom d'utilisateur", "Username").fill(OPERATOR.username);
  await password.fill("pas le bon mot de passe");
  await button("Continuer", "Continue").click();
  await page.getByText(t("Connexion refusée", "Sign-in refused")).waitFor();
  await shot("password refused", { caption: "A wrong password is refused, without saying which part was wrong", highlight: page.getByRole("alert") });

  await password.fill(OPERATOR.password);
  await button("Continuer", "Continue").click();
  await heading("Code de vérification", "Verification code").waitFor();
  check((await page.request.get(`${url}/v1/session`)).status() === 401, "the password alone opened a session");
  // The code that finished the setup: right, and already used.
  await code.fill(totpCode(secret, used));
  await button("Se connecter", "Sign in").click();
  await page.getByText(t("Code refusé", "Code refused")).waitFor();
  await shot("code refused", { caption: "The password alone opens nothing, and a code that was already used is refused", highlight: page.getByRole("alert") });

  await code.fill(totpCode(secret, Math.max(used + 1, totpStep(new Date()))));
  await button("Se connecter", "Sign in").click();
  await heading("Entreprises", "Companies").waitFor();
  await shot("signed in again", { caption: "The next code opens the console" });

  expectRefusal({ status: 410, url: /\/v1\/setup\/open$/ });
  await page.goto(link);
  await heading("Ce lien ne fonctionne plus", "This link no longer works").waitFor();
  await shot("link used", { caption: "The same link a second time no longer works" });

  await page.goto(`${url}/`);
  await heading("Entreprises", "Companies").waitFor();
  closeOperator(ctx);
  await page.reload();
  await heading("Connexion", "Sign in").waitFor();
  log("closing the account on the server ended its session at once");
  await shot("account closed", { caption: "Closing the account on our server ends its session at once" });
};

export default consoleSignIn;
