/** Signing in to our own Console, playing the authenticator app: the key is read off the page, as a person without a camera would. */
import { totpCode, totpStep } from "../../apps/api/src/auth/totp.js";
import type { DriveContext } from "./browser.js";
import { runOperatorCommand } from "./stack.js";

export const OPERATOR = { username: "awa", name: "Awa", password: "trois camions bleus a Douala" };
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function check(holds: boolean, what: string): void {
  if (!holds) throw new Error(what);
}

export function consoleUrl({ state }: Pick<DriveContext, "state">): string {
  if (state.console === undefined) throw new Error("this slot has no Console: pnpm verify up --console");
  return state.console.url;
}

/** Creates the account, closing the one an earlier run may have left open, and returns its one-time link. */
export function createOperator(ctx: Pick<DriveContext, "state" | "log">): string {
  try {
    closeOperator(ctx);
    ctx.log("closed the account an earlier run left open");
  } catch {
    // The usual case: there is none.
  }
  const created = runOperatorCommand(ctx.state, "create", "--username", OPERATOR.username, "--name", OPERATOR.name);
  const link = created.split("\n").find((line) => line.startsWith(`${consoleUrl(ctx)}/setup#`));
  if (link === undefined) throw new Error(`operator create printed no link: ${created}`);
  return link;
}

export function closeOperator({ state }: Pick<DriveContext, "state">): void {
  runOperatorCommand(state, "disable", "--username", OPERATOR.username);
}

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

/** From the one-time link to the companies. `onPassword` and `onPhone` are where a reel takes its pictures. */
export async function setUpOperator(
  { page, lang, t, log }: DriveContext,
  link: string,
  { onPassword, onPhone }: { onPassword?: () => Promise<unknown>; onPhone?: () => Promise<unknown> } = {},
): Promise<{ secret: Buffer; step: number }> {
  await page.goto(link);
  // Like the company app, it starts in French until this device chooses otherwise.
  if (lang === "en") await page.getByRole("button", { name: "English", exact: true }).click();
  await page.getByRole("heading", { name: t("Bonjour Awa", "Hello Awa"), exact: true }).waitFor();
  check(!page.url().includes("#"), `the link is still in the address: ${page.url()}`);
  log("the one-time link opened, and left the address bar");
  await onPassword?.();

  await page.getByLabel(t("Nouveau mot de passe", "New password"), { exact: true }).fill(OPERATOR.password);
  await page.getByLabel(t("Confirmez le mot de passe", "Confirm the password"), { exact: true }).fill(OPERATOR.password);
  await page.getByRole("button", { name: t("Continuer", "Continue"), exact: true }).click();
  await page.getByRole("heading", { name: t("Associez votre téléphone", "Link your phone"), exact: true }).waitFor();
  const shown = await page.locator('[translate="no"]').innerText();
  const secret = fromBase32(shown.replace(/\s/g, ""));
  check(secret.length === 20, `the key on the page is ${secret.length} bytes, expected 20`);
  await onPhone?.();

  const step = totpStep(new Date());
  await page.getByLabel(t("Code à six chiffres", "Six-digit code"), { exact: true }).fill(totpCode(secret, step));
  await page.getByRole("button", { name: t("Terminer et ouvrir la console", "Finish and open the console"), exact: true }).click();
  await page.getByRole("heading", { name: t("Entreprises", "Companies"), exact: true }).waitFor();
  return { secret, step };
}
