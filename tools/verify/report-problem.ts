import type { Locator } from "playwright-core";
import type { DriveContext } from "./browser.js";

/**
 * Fills "Report a problem", sends it and leaves the confirmation: it names who
 * acts next, and stays until it is closed unless that is the reader.
 */
export async function reportProblem(
  { page, t, quiet }: Pick<DriveContext, "page" | "t" | "quiet">,
  form: Locator,
  { what, canDrive }: { what: string; canDrive: boolean },
): Promise<void> {
  await fillProblem({ t }, form, { what, canDrive });
  await form.getByRole("button", { name: t("Signaler le problème", "Report the problem"), exact: true }).click();
  await page.getByText(t("Problème signalé", "Problem reported")).first().waitFor();
  const close = form.getByRole("button", { name: t("Fermer", "Close"), exact: true }).last();
  if (await close.isVisible()) await close.click();
  await form.waitFor({ state: "detached" });
  await quiet();
}

export async function fillProblem(
  { t }: Pick<DriveContext, "t">,
  form: Locator,
  { what, canDrive }: { what: string; canDrive: boolean },
): Promise<void> {
  await form.getByLabel(t("Quel est le problème ?", "What is wrong?")).fill(what);
  await form.getByText(canDrive ? t("Oui", "Yes") : t("Non", "No"), { exact: true }).click();
}
