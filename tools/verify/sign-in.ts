import { resolveAccount } from "./accounts.js";
import { signOutThroughNameMenu, type DriveContext } from "./browser.js";

export const PHONE = { width: 360, height: 740 };
export const DESKTOP = { width: 1440, height: 900 };

/** Hands the browser to another seeded person, on the screen size they work on. The name menu is easiest on a wide one. */
export async function signInAs(
  { page, quiet }: Pick<DriveContext, "page" | "quiet">,
  role: string,
  viewport: { width: number; height: number },
): Promise<void> {
  await page.setViewportSize(DESKTOP);
  const account = resolveAccount(role);
  await signOutThroughNameMenu(page);
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(account.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => !url.pathname.includes("login"));
  await page.setViewportSize(viewport);
  await quiet();
}

/** A one-pixel picture: the proof is that it travels, not what it shows. */
export const ONE_PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
