import type { Page } from "playwright-core";
import { openSidebar, signOutThroughNameMenu, type DriveScript } from "../browser.js";
import { openListRow } from "../list-row.js";
import { resolveAccount } from "../accounts.js";
import { leaveConfirmation, REPAIRED } from "../report-problem.js";

/**
 * VH003's brake repair from grounded to released (#92): the technician
 * completes the work order and the status block turns amber, "Repair done,
 * waiting for release to service", with no release button for him; the
 * Administrateur then sees Release to service, releases, and it turns green.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:repaired-awaiting-release --role technician --lang en
 */
const flow: DriveScript = async ({ page, t, lang, shot, quiet, log, apiGet }) => {
  // The header's status block, not a toast: it opens with one of these leads.
  const status = page
    .locator("[role=status]")
    .filter({ hasText: /^(Off the road|Repair done|Available|À l'arrêt|Réparation terminée|Disponible)/ })
    .first();
  const release = t("Remettre en route", "Put back on the road");

  const openVh003 = async () => {
    await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
    await openListRow(page, "VH003");
    await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor({ timeout: 90_000 });
    await quiet();
  };
  // develop before #92 has no data-tone; "unknown" lets a before run reach the completion.
  const tone = async () => (await status.getAttribute("data-tone")) ?? "unknown";
  const settle = () => page.waitForTimeout(600);

  await openVh003();
  const assetId = /\/assets\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  if (!["critical", "unknown"].includes(await tone())) throw new Error(`VH003 should start red, got ${await tone()}`);
  await shot("grounded", { caption: "The brake repair is in progress: VH003 is red, grounded", highlight: status });

  await status.getByRole("button", { name: t("Terminer la réparation", "Finish the repair"), exact: true }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog.waitFor();
  await dialog.getByLabel(t("Ce qui a été fait", "What was done")).fill("Brake lines bled, pressure sensor replaced");
  await dialog.getByRole("group", { name: t("Le problème est-il réglé ?", "Is the problem fixed?") }).getByText(t("Oui", "Yes"), { exact: true }).click();
  const noCost = dialog.getByRole("button", { name: t("Aucun coût", "No cost"), exact: true });
  if ((await noCost.count()) > 0) await noCost.first().click();
  await dialog.getByRole("button", { name: t("Terminer la réparation", "Finish the repair"), exact: true }).click();
  await leaveConfirmation({ page, t }, new RegExp(`^${t("Réparation terminée", "Repair finished")}`));
  await quiet();
  // Completing leaves the work order's record panel open over the header.
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()) > 0; i += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
  await page.getByText(REPAIRED[lang]).waitFor({ timeout: 15_000 }).catch(() => {
    throw new Error("the header stays red after the repair");
  });
  await settle();
  if ((await tone()) !== "waiting") throw new Error(`expected amber, got ${await tone()}`);
  if ((await status.getByRole("button", { name: release, exact: true }).count()) !== 0) {
    throw new Error("the technician who completed the repair is offered the release");
  }
  await shot("repaired-technician", {
    caption: "Repair done: amber, and it names who puts the truck back. The technician gets no release button",
    highlight: status,
  });

  await signInAs(page, "admin");
  await openVh003();
  if ((await tone()) !== "waiting") throw new Error(`the Administrateur should see amber, got ${await tone()}`);
  const releaseButton = status.getByRole("button", { name: release, exact: true });
  if (await releaseButton.isDisabled()) throw new Error("Release to service is locked for the Administrateur");
  await shot("repaired-admin", { caption: "The Administrateur sees the same amber state with Release to service", highlight: releaseButton });

  await releaseButton.click();
  const form = page.getByRole("dialog").last();
  await form.waitFor();
  await settle();
  await shot("release-form", { caption: "Releasing asks the Administrateur to confirm" });
  await form.getByRole("button", { name: release, exact: true }).click();
  await quiet();
  await page.getByText(t("Disponible.", "Available."), { exact: true }).waitFor({ timeout: 15_000 });
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()) > 0; i += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
  await settle();
  if ((await tone()) !== "success") throw new Error(`expected green after release, got ${await tone()}`);
  await shot("released", { caption: "Released to service: VH003 is green, available", highlight: status });

  const after = await apiGet(`/v1/assets/${assetId}`);
  const state = (after.body as { availability?: { state?: string } }).availability?.state;
  if (after.status !== 200 || state !== "AVAILABLE") throw new Error(`GET /v1/assets/${assetId} → ${after.status} ${state ?? "?"}`);
  log(`api cross-check: VH003 availability ${state}`);
};

async function signInAs(page: Page, role: string) {
  const account = resolveAccount(role);
  await signOutThroughNameMenu(page);
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(account.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

export default flow;
