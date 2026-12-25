import type { Locator, Page } from "playwright-core";
import { openSidebar, signOutThroughNameMenu, type DriveContext, type DriveScript } from "../browser.js";
import { resolveAccount } from "../accounts.js";
import { leaveConfirmation, reportProblem } from "../report-problem.js";

/**
 * Release readiness and decision wording (#501, #500, #534, #515), on VH003.
 *
 * As the technician (start here): complete VH003's brake work order; its panel
 * says a manager must put it back on the road, in amber, as the header does (#500).
 * Then report a second, safety-critical problem. As the Administrateur:
 * Put back on the road is shown locked, naming that problem, because the server
 * refuses with SAFETY_ISSUE_OPEN (#501); the expense form says who has to
 * approve the typed amount: nobody at 50 000, the Director at 1 500 000
 * (#534). As Finance: Reject on a waiting entry names the entry and says what follows
 * (#515). Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:release-readiness --role technician --lang en --reel
 */
const STEERING = "Steering locks on the left at low speed";

const settle = (ctx: DriveContext) => ctx.page.waitForTimeout(700);

async function openVh003(ctx: DriveContext): Promise<string> {
  const { page, t, quiet } = ctx;
  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
  await page.getByRole("button", { name: /VH003/ }).first().click();
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor({ timeout: 90_000 });
  await quiet();
  const assetId = /\/assets\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  if (assetId === undefined) throw new Error(`no asset id in ${page.url()}`);
  return assetId;
}

async function closeDialogs(page: Page) {
  for (let i = 0; i < 4 && (await page.getByRole("dialog").count()) > 0; i += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}

function statusBlock(ctx: DriveContext): Locator {
  return ctx.page
    .locator("[role=status][data-tone]")
    .filter({ hasText: /^(Off the road|Repair done|Available|À l'arrêt|Réparation terminée|Disponible)/ })
    .first();
}

async function signInAs(page: Page, role: string) {
  const account = resolveAccount(role);
  await signOutThroughNameMenu(page);
  await page.getByLabel(/^(Code de l'entreprise|Company code)$/).fill(account.workspace);
  await page.getByLabel(/^(Identifiant|Username)$/).fill(account.username);
  await page.getByLabel(/^(Code PIN|PIN code)$/).fill(account.pin);
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await page.waitForURL((url) => url.pathname === "/");
}

/** #500: the completed grounding order's note is amber, the header's tone. */
async function completeTheRepair(ctx: DriveContext) {
  const { page, t, shot, quiet } = ctx;
  const status = statusBlock(ctx);
  await status.getByRole("button", { name: t("Terminer les travaux", "Complete work"), exact: true }).click();
  const form = page.getByRole("dialog").last();
  await form.waitFor();
  await form.getByLabel(t("Ce qui a été fait", "What was done")).fill("Brake lines bled, pressure sensor replaced");
  await form.getByRole("group", { name: t("Le problème est-il réglé ?", "Is the problem fixed?") }).getByText(t("Oui", "Yes"), { exact: true }).click();
  const noCost = form.getByRole("button", { name: t("Aucun coût", "No cost"), exact: true });
  if ((await noCost.count()) > 0) await noCost.first().click();
  await form.getByRole("button", { name: t("Terminer les travaux", "Complete work"), exact: true }).click();
  await leaveConfirmation({ page, t }, new RegExp(`^${t("Travaux terminés", "Work completed")}`));
  await quiet();

  const note = page
    .getByRole("dialog")
    .last()
    .locator("[data-tone]")
    .filter({ hasText: t("reste à l'arrêt jusqu'à ce qu'un responsable le remette en route", "stays off the road until a manager puts it back") });
  await note.waitFor({ timeout: 15_000 });
  await page.locator("[role=status][data-tone=waiting]").first().waitFor({ timeout: 15_000 });
  const tone = await note.getAttribute("data-tone");
  if (tone !== "warning") throw new Error(`the work order's note is ${tone}, the header amber`);
  await settle(ctx);
  await shot("note-amber", {
    caption: "Repair done: the work order's note is amber, like the vehicle header behind it",
    highlight: note,
  });
  await closeDialogs(page);
}

async function reportSteering(ctx: DriveContext) {
  const { page, t, quiet } = ctx;
  await page
    .getByRole("button", { name: new RegExp(`^(${t("Signaler un problème", "Report a problem")}|${t("Problème", "Problem")})$`) })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("Signaler un problème", "Report a problem") });
  await dialog.waitFor();
  await reportProblem(ctx, dialog, { what: STEERING, canDrive: false });
  await closeDialogs(page);
}

/** #501: Release to service is locked while the steering problem is open, and says so. */
async function releaseLocked(ctx: DriveContext, assetId: string) {
  const { page, t, shot, log, apiGet } = ctx;
  const status = statusBlock(ctx);
  const release = status.getByRole("button", { name: t("Remettre en route", "Put back on the road"), exact: true });
  await release.waitFor();
  if (!(await release.isDisabled())) throw new Error("Release to service is offered while the steering problem is open");
  // The header sentence and the release hint both name it now.
  const reason = status.getByText(STEERING, { exact: false }).first();
  await reason.waitFor({ timeout: 5_000 }).catch(() => {
    throw new Error("the locked release does not name the open steering problem");
  });
  await settle(ctx);
  await shot("release-locked", {
    caption: "Another safety-critical problem is open: Release to service is locked and names it",
    highlight: release.locator("xpath=.."),
  });

  const detail = await apiGet(`/v1/assets/${assetId}`);
  const others = (detail.body as { availability?: { otherOpenSafetyIssues?: Array<{ description: string }> } })
    .availability?.otherOpenSafetyIssues;
  if (others?.[0]?.description !== STEERING) throw new Error(`GET /v1/assets → otherOpenSafetyIssues ${JSON.stringify(others)}`);
  log(`api cross-check: availability.otherOpenSafetyIssues = [${others.map((o) => o.description).join(", ")}]`);
}

/** #874: once the amount is typed, one line names the person who approves it. */
async function whoApproves(ctx: DriveContext) {
  const { page, t, shot } = ctx;
  await page
    .getByRole("button", { name: new RegExp(`^(${t("Saisir une dépense", "Record expense")}|${t("Dépense", "Expense")})$`) })
    .first()
    .click();
  const form = page.getByRole("dialog").last();
  const amount = form.getByLabel(t("Montant (FCFA)", "Amount (FCFA)"));
  await amount.waitFor();
  const line = form.locator("[data-slot='next-step']");
  if ((await line.count()) > 0) throw new Error(`the form names an approver before an amount: ${await line.textContent()}`);

  for (const [typed, expected] of [
    ["50000", t("Personne n'a besoin de l'approuver.", "Nobody has to approve it.")],
    ["1500000", t("(Direction) doit l'approuver.", "(Director) has to approve it.")],
  ] as const) {
    await amount.fill(typed);
    await line.filter({ hasText: expected }).waitFor({ timeout: 10_000 }).catch(async () => {
      throw new Error(`at ${typed} FCFA the line says: ${(await line.textContent().catch(() => null)) ?? "nothing"}`);
    });
  }
  await settle(ctx);
  await shot("who-approves", { caption: "At 1 500 000 FCFA the form names the Director, who decides it", highlight: line });
  // Typed data: closing asks to discard first.
  await form.getByRole("button", { name: t("Annuler", "Cancel"), exact: true }).click();
  await page.getByRole("button", { name: t("Abandonner", "Discard"), exact: true }).click();
  await page.getByRole("dialog").first().waitFor({ state: "hidden" });
}

/** #515: the reject dialog names the entry and what follows. */
async function rejectDialog(ctx: DriveContext) {
  const { page, t, shot, quiet, apiGet, log } = ctx;
  const me = await apiGet("/v1/me");
  const principalId = (me.body as { principalId?: string }).principalId;
  const queue = await apiGet("/v1/finance/approvals");
  const entry = ((queue.body as {
    entries?: Array<{ entryNumber: string; submittedByPrincipalId: string; directionDecides: boolean; recordedBy: { displayName: string | null } }>;
  }).entries ?? []).find((item) => !item.directionDecides && item.submittedByPrincipalId !== principalId);
  if (entry === undefined) throw new Error("nothing waiting for Finance (reseed?)");

  await (await openSidebar(page)).getByRole("link", { name: t("Argent", "Money") }).click();
  await page.getByRole("heading", { level: 1, name: t("Argent", "Money") }).waitFor();
  await quiet();
  // Money opens on its Overview (#664); the queue is the To approve tab.
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: new RegExp(`^${t("À approuver", "To approve")}`) }).click();
  const row = page.locator("tr, [data-slot='data-table-row']").filter({ hasText: entry.entryNumber, visible: true });
  await row.waitFor();
  await quiet();
  await row.getByRole("button", { name: `${t("Rejeter l'écriture", "Reject entry")} ${entry.entryNumber}`, exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("textbox") });
  await dialog.waitFor();
  const describedBy = await dialog.getAttribute("aria-describedby");
  const description = page.locator(`[id="${describedBy ?? ""}"]`);
  const text = (await description.textContent()) ?? "";
  if (!text.startsWith(entry.entryNumber)) throw new Error(`the reject dialog does not name ${entry.entryNumber}: ${text}`);
  if (!text.includes(t("L'écriture n'est pas comptée.", "It is not counted."))) throw new Error(`no consequence: ${text}`);
  log(`reject dialog: ${text}`);
  await settle(ctx);
  await shot("reject-dialog", {
    caption: `Reject names ${entry.entryNumber}, who reads the reason, and that it is not counted`,
    highlight: description,
  });
  await dialog.getByRole("button", { name: t("Annuler", "Cancel"), exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}

const flow: DriveScript = async (ctx) => {
  const { page } = ctx;
  const assetId = await openVh003(ctx);
  await completeTheRepair(ctx);
  await reportSteering(ctx);

  await signInAs(page, "admin");
  await openVh003(ctx);
  await releaseLocked(ctx, assetId);
  await whoApproves(ctx);

  await signInAs(page, "finance");
  await rejectDialog(ctx);
};

export default flow;
