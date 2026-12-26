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
  await leaveConfirmation({ page, t }, new RegExp(t("Problème signalé", "Problem reported")));
  await form.waitFor({ state: "detached" });
  await quiet();
}

/** Waits until a form says it is saved, and closes it when it stayed open to say who acts next. */
export async function leaveConfirmation({ page, t }: Pick<DriveContext, "page" | "t">, saved: RegExp): Promise<void> {
  // Only the form's own answer or its toast: a history list on the page can hold the same words.
  await page.locator("[role='dialog'] [role='status'], [data-slot='toast']").getByText(saved).first().waitFor();
  const staying = page.getByRole("dialog").filter({ has: page.getByRole("status").filter({ hasText: t("La suite", "What happens next") }) });
  if (!(await staying.first().isVisible())) return;
  await staying.last().getByRole("button", { name: t("Fermer", "Close"), exact: true }).last().click();
  await staying.first().waitFor({ state: "detached" });
}

/** The truck page's line once the repair is done: it names who puts the truck back on the road. */
export const REPAIRED = {
  fr: /^Réparation terminée — .+ (doit|doivent|pouvez) le remettre en route\./,
  en: /^Repair done — .+ (must|can) put it back on the road\./,
} as const;

/** Waits until a form was sent, and closes it when it stayed open to say who acts next. */
export async function leaveSentForm({ t }: Pick<DriveContext, "t">, form: Locator): Promise<void> {
  await form.locator("form").waitFor({ state: "detached" });
  if (await form.isVisible()) await form.getByRole("button", { name: t("Fermer", "Close"), exact: true }).last().click();
  await form.waitFor({ state: "detached" });
}

export async function fillProblem(
  { t }: Pick<DriveContext, "t">,
  form: Locator,
  { what, canDrive }: { what: string; canDrive: boolean },
): Promise<void> {
  await form.getByLabel(t("Quel est le problème ?", "What is wrong?")).fill(what);
  await form.getByText(canDrive ? t("Oui", "Yes") : t("Non", "No"), { exact: true }).click();
}

/** One of a side panel's steps: its button, or its line behind "More actions", which this opens. */
export async function panelStep({ page, t }: Pick<DriveContext, "page" | "t">, panel: Locator, name: string): Promise<Locator> {
  const button = panel.getByRole("button", { name, exact: true });
  const more = panel.getByRole("button", { name: t("Autres actions", "More actions"), exact: true });
  await button.or(more).first().waitFor({ timeout: 5_000 });
  if (await button.isVisible()) return button;
  await more.click();
  const line = page.getByRole("menuitem", { name, exact: true });
  await line.waitFor({ timeout: 5_000 });
  return line;
}
