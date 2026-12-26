/**
 * Signing in without the company code (#974): a company's link fills it in on a
 * new phone, then the phone offers the people who signed in on it and asks only
 * for the PIN. A phone holds one session: the next person's sign-in ends the
 * earlier one on the server.
 * Run: pnpm verify drive flow:sign-in-people --role admin --lang en --viewport 390x844
 */
import type { Page } from "playwright-core";
import { resolveAccount, type DemoAccount } from "../accounts.js";
import { type DriveScript, signOutThroughNameMenu, typeSignIn } from "../browser.js";

const SESSIONS_KEY = "routiq.sessions.v1";

const script: DriveScript = async ({ page, state, nav, quiet, shot, t, log, expectRefusal }) => {
  const nadege = resolveAccount("finance");
  const clarisse = resolveAccount("cashier");
  const herve = resolveAccount("technician");

  const pin = page.getByLabel(t("Code PIN", "PIN code"), { exact: true });
  const username = page.getByLabel(t("Identifiant", "Username"), { exact: true });
  const companyCode = page.getByLabel(t("Code de l'entreprise", "Company code"), { exact: true });
  const button = (fr: string, en: string) => page.getByRole("button", { name: t(fr, en), exact: true });
  const someoneElse = button("Autre personne", "Someone else");
  const person = (who: DemoAccount) => page.getByRole("button", { name: new RegExp(who.displayName) });
  const submit = () => button("Se connecter", "Sign in").click();
  const opens = async () => {
    await page.waitForURL((url) => url.pathname === "/", { timeout: 30_000 });
    // The list shows the person's name once the server has given it.
    await page.waitForFunction(
      (key) => {
        const kept = JSON.parse(localStorage.getItem(key) ?? "{}") as { people?: { displayName?: string }[] };
        return kept.people?.[0]?.displayName !== undefined;
      },
      SESSIONS_KEY,
      { timeout: 20_000 },
    );
    await quiet();
  };
  const signedOut = async () => {
    await signOutThroughNameMenu(page);
    await page.waitForURL((url) => url.pathname === "/login");
    await quiet();
  };
  const tokenOf = (where: Page) =>
    where.evaluate((key) => {
      const kept = JSON.parse(localStorage.getItem(key) ?? "{}") as { activeKey?: string; sessions?: Record<string, { token: string }> };
      return kept.sessions?.[kept.activeKey ?? ""]?.token;
    }, SESSIONS_KEY);
  const answers = async (token: string | undefined) =>
    (await page.request.get(`${state.urls.api}/v1/me`, { headers: { authorization: `Bearer ${token ?? ""}` } })).status();

  // 1. The link an administrator sends.
  await nav("/more/people/access");
  await quiet();
  const link = page.getByText(`/login?company=${nadege.workspace}`);
  await link.scrollIntoViewIfNeeded();
  const address = (await link.textContent()) ?? "";
  await shot("company-link", { caption: "People → App access: the sign-in link to send to someone new", highlight: link });

  // 2. A phone nobody has used.
  await signedOut();
  await page.evaluate((key) => localStorage.removeItem(key), SESSIONS_KEY);
  await page.goto(address);
  await username.waitFor({ timeout: 60_000 });
  if ((await companyCode.count()) !== 0) throw new Error("the link did not fill in the company");
  await shot("new-phone", { caption: "The link on a new phone: the company is filled in" });
  await username.fill(nadege.username);
  await pin.fill(nadege.pin);
  await submit();
  await opens();
  log(`${nadege.username} signed in from the link without typing the company code`);

  // 3. The next morning: a PIN, nothing else.
  await signedOut();
  await page.goto(new URL("/login", state.urls.web).href);
  await pin.waitFor({ timeout: 60_000 });
  if ((await username.count()) + (await companyCode.count()) !== 0) throw new Error("the phone asks for more than the PIN");
  await page.getByText(nadege.displayName, { exact: true }).waitFor();
  await shot("only-the-pin", { caption: "Next time, the phone knows who it is: only the PIN is asked" });
  await button("Code PIN oublié ?", "Forgot your PIN?").click();
  await shot("forgot-pin", { caption: "A forgotten PIN: who can give a new one" });
  await pin.fill(nadege.pin);
  await submit();
  await opens();
  log(`${nadege.username} came back with the PIN alone`);

  // 4. A shared phone.
  for (const next of [clarisse, herve]) {
    await signedOut();
    if (await button("Choisir un nom", "Choose a name").isVisible()) await button("Choisir un nom", "Choose a name").click();
    await someoneElse.click();
    if ((await companyCode.count()) !== 0) throw new Error("the company is asked again for a colleague");
    await username.fill(next.username);
    await pin.fill(next.pin);
    await submit();
    await opens();
  }
  await signedOut();
  for (const who of [nadege, clarisse, herve]) await person(who).waitFor();
  await shot("who-are-you", { caption: "A phone three people share: tap your name" });

  expectRefusal({ status: 401, url: /\/v1\/auth\/login$/ });
  await person(clarisse).click();
  await pin.waitFor();
  await pin.pressSequentially("000000");
  await submit();
  await page.getByRole("alert").waitFor();
  await quiet();
  await shot("wrong-pin", { caption: "A wrong PIN: the name stays, only the PIN is typed again" });

  // 5. This tab was already on the sign-in screen when someone signed in from another one.
  const otherTab = await page.context().newPage();
  await otherTab.goto(new URL("/login", state.urls.web).href);
  await typeSignIn(otherTab, herve);
  await otherTab.waitForURL((url) => url.pathname === "/", { timeout: 30_000 });
  const earlier = await tokenOf(otherTab);
  if ((await answers(earlier)) !== 200) throw new Error("the first person's session never worked");
  await otherTab.close();
  await pin.fill(clarisse.pin);
  await submit();
  await opens();
  for (let i = 0; i < 20 && (await answers(earlier)) !== 401; i++) await page.waitForTimeout(250);
  if ((await answers(earlier)) !== 401) throw new Error("the first person's session still works on the server");
  if ((await answers(await tokenOf(page))) !== 200) throw new Error("the second person's session does not work");
  log(`${herve.username}'s session answers 401 once ${clarisse.username} has signed in on the same phone`);

  // 6. Someone leaves.
  await signedOut();
  await button("Retirer une personne de ce téléphone", "Remove someone from this phone").click();
  await shot("remove-someone", { caption: "Someone who no longer uses this phone can be taken off it" });
  await button(`Retirer ${herve.displayName}`, `Remove ${herve.displayName}`).click();
  await button("Terminé", "Done").click();
  if ((await person(herve).count()) !== 0) throw new Error("the removed person is still offered");
  await shot("removed", { caption: "Hervé is no longer offered; the account has not changed" });
};

export default script;
