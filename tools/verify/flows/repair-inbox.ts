import { mustCommand, readAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { fillProblem, leaveConfirmation, leaveSentForm } from "../report-problem.js";
import { DESKTOP, ONE_PIXEL, PHONE, signInAs } from "../sign-in.js";

/**
 * One problem from the person who sees it to the vehicle back on the road, then
 * sent back by its driver (#885, #764): the Director reports it, the technician
 * says "I'm on it", plans and finishes, the Administrator puts the truck back
 * on the road, the driver says "Not repaired" with a picture, and it is first
 * in the technician's inbox. The technician works on a phone, the office on a
 * desktop; the inbox read is checked at each hand-over.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:repair-inbox --role director --lang en
 */
const flow: DriveScript = async (ctx) => {
  const { page, t, nav, shot, quiet, log, apiGet, state } = ctx;
  const what = `${t("Les freins ne répondent plus", "The brakes no longer respond")} (${new Date().toISOString().slice(11, 19)})`;
  const still = t("La pédale va toujours jusqu'au plancher", "The pedal still goes to the floor");
  const notRepaired = t("Pas réparé", "Not repaired");
  const inbox = async () => {
    await nav("/maintenance");
    await page.locator("[data-slot='inbox-row']").first().waitFor();
    await quiet();
  };
  const section = (code: string) => page.locator(`[data-section='${code}']`);
  const row = (code: string) => section(code).locator("[data-slot='inbox-row']").filter({ hasText: what });
  const isIn = async (code: string) => {
    await row(code).waitFor();
    const { body } = await apiGet("/v1/maintenance/inbox");
    const sections = (body as { sections: Array<{ code: string; items: Array<{ issue: { description: string } | null }> }> }).sections;
    const found = sections.filter((s) => s.items.some((item) => item.issue?.description === what)).map((s) => s.code);
    if (found.join() !== code) throw new Error(`the problem is in ${found.join() || "no section"}, expected ${code}`);
    log(`inbox: ${code}`);
  };

  // Sali drives VH001; nobody does in the seed.
  const assets = (await apiGet("/v1/assets?search=VH001")).body as { items: Array<{ id: string; assetCode: string; rowVersion: number }> };
  const truck = assets.items.find((asset) => asset.assetCode === "VH001");
  if (truck === undefined) throw new Error("VH001 is not in the fleet");
  const candidates = (await readAs(state, "admin", `/v1/assets/${truck.id}/custodian-candidates`)).body as {
    items: Array<{ membershipId: string; role: string }>;
  };
  const driver = candidates.items.find((member) => member.role === "DRIVER");
  if (driver === undefined) throw new Error("no driver can hold VH001");
  await mustCommand(state, "admin", "assign-asset", { assetId: truck.id, custodianMembershipId: driver.membershipId }, truck.rowVersion);

  await page.setViewportSize(DESKTOP);
  await nav("/maintenance/problems");
  await page.getByRole("button", { name: t("Signaler un problème", "Report a problem") }).first().click();
  const report = page.getByRole("dialog", { name: t("Signaler un problème", "Report a problem") });
  await report.getByRole("combobox", { name: t("Camion", "Truck") }).click();
  await page.getByRole("option", { name: /VH001/ }).first().click();
  await fillProblem({ t }, report, { what, canDrive: false });
  await shot("director-report", { caption: "The Director reports it: three answers", highlight: report });
  await report.getByRole("button", { name: t("Signaler le problème", "Report the problem"), exact: true }).click();
  await leaveConfirmation({ page, t }, new RegExp(t("Problème signalé", "Problem reported")));

  await signInAs(ctx, "technician", PHONE);
  await inbox();
  await isIn("NEW");
  await shot("technician-new", { caption: "Hervé opens the app: the truck that can't drive is first", highlight: row("NEW") });
  await row("NEW").getByRole("button", { name: t("Je m'en occupe", "I'm on it"), exact: true }).click();
  await isIn("TAKEN");
  await quiet();
  await shot("technician-taken", { caption: "One tap: everyone sees who is on it", highlight: row("TAKEN") });
  await row("TAKEN").getByRole("link", { name: what }).click();
  await page.getByRole("dialog").locator("[data-slot='repair-steps']").first().waitFor();
  await quiet();
  await shot("problem-steps", { caption: "The same steps on the problem" });
  await nav(`/assets/${truck.id}`);
  await page.locator("[data-slot='repair-steps']").first().waitFor();
  await quiet();
  await shot("vehicle-steps", { caption: "And on the vehicle" });
  await inbox();
  await row("TAKEN").getByRole("button", { name: t("Planifier la réparation", "Plan the repair"), exact: true }).click();
  const plan = page.getByRole("dialog", { name: t("Planifier la réparation", "Plan the repair") });
  await plan.waitFor();
  await quiet();
  await shot("technician-plan", { caption: "The plan already knows the truck and the problem", highlight: plan });
  await plan.getByLabel(t("Coût prévu", "Expected cost")).fill("45000");
  await plan.getByRole("button", { name: t("Planifier la réparation", "Plan the repair"), exact: true }).click();
  await leaveSentForm({ t }, plan);
  await isIn("UNDER_WAY");
  await shot("technician-under-way", { caption: "The repair is under way", highlight: row("UNDER_WAY") });
  await row("UNDER_WAY").getByRole("button", { name: t("Terminer la réparation", "Finish the repair"), exact: true }).click();
  const finish = page.getByRole("dialog", { name: t("Terminer la réparation", "Finish the repair") });
  await finish.waitFor();
  await quiet();
  await shot("technician-finish", { caption: "Finishing it", highlight: finish });
  await finish.getByText(t("Oui", "Yes"), { exact: true }).first().click();
  await finish.getByLabel(t("Combien a coûté la réparation ?", "How much did the repair cost?")).fill("40000");
  const whoPaid = finish.getByRole("group", { name: t("Qui a payé ?", "Who paid?") });
  await whoPaid.getByText(t("Pas encore payé", "Not paid yet"), { exact: true }).click();
  await finish.getByRole("button", { name: t("Terminer la réparation", "Finish the repair"), exact: true }).click();
  await finish.locator("form").waitFor({ state: "detached" });
  await shot("technician-finish-sent", { caption: "It says who acts next", highlight: finish });
  await leaveSentForm({ t }, finish);
  await isIn("TO_RELEASE");
  await shot("technician-waits-for-release", { caption: "Repaired: the truck waits for the office to put it back on the road", highlight: row("TO_RELEASE") });

  await signInAs(ctx, "admin", DESKTOP);
  await inbox();
  await shot("admin-inbox", { caption: "Boris sees the truck waiting for him", highlight: row("TO_RELEASE") });
  const release = t("Remettre en route", "Put back on the road");
  await row("TO_RELEASE").getByRole("button", { name: release, exact: true }).click();
  const releasing = page.getByRole("dialog", { name: release });
  await releasing.waitFor();
  await quiet();
  await shot("admin-release", { caption: "One question before the truck goes back to work", highlight: releasing });
  await releasing.getByRole("button", { name: release, exact: true }).click();
  await leaveSentForm({ t }, releasing);
  await isIn("DONE");
  await shot("admin-done", { caption: "Back on the road", highlight: row("DONE") });

  await signInAs(ctx, "driver", PHONE);
  await nav(`/assets/${truck.id}/maintenance`);
  await page.getByRole("button", { name: notRepaired, exact: true }).waitFor();
  await quiet();
  await shot("driver-last-repair", { caption: "The driver sees the last repair" });
  await page.getByRole("button", { name: notRepaired, exact: true }).click();
  const back = page.getByRole("dialog", { name: notRepaired });
  await back.getByLabel(t("Qu'est-ce qui ne va pas ?", "What is still wrong?")).fill(still);
  await back.locator("input[type=file]").first().setInputFiles({ name: "pedale.png", mimeType: "image/png", buffer: ONE_PIXEL });
  await back.getByText("pedale.png").waitFor();
  await back.getByText(t("Non", "No"), { exact: true }).click();
  await quiet();
  await shot("driver-not-repaired", { caption: "A sentence, a picture, can it be driven", highlight: back });
  await back.getByRole("button", { name: t("Renvoyer à l'atelier", "Send it back"), exact: true }).click();
  const repair = page.getByRole("dialog", { name: what });
  await repair.getByText("pedale.png").waitFor();
  await quiet();
  await shot("driver-sent-back", { caption: "Sent back, with the picture" });
  await repair.getByRole("button", { name: t("Fermer", "Close"), exact: true }).first().click();
  await repair.waitFor({ state: "detached" });

  await signInAs(ctx, "technician", PHONE);
  await inbox();
  await isIn("SENT_BACK");
  const first = page.locator("[data-slot='inbox-row']").first();
  if (!((await first.textContent()) ?? "").includes(still)) throw new Error("the sent-back repair is not the first row");
  await shot("technician-sent-back", { caption: "First in Hervé's inbox: who, why", highlight: row("SENT_BACK") });
  await row("SENT_BACK").getByRole("link", { name: what }).click();
  await page.getByRole("dialog").getByText("pedale.png").first().waitFor();
  await quiet();
  await shot("sent-back-problem", { caption: "The picture is on the problem" });
  await nav(`/assets/${truck.id}/history`);
  const story = page.getByTestId("history-story").filter({ hasText: what }).first();
  await story.waitFor();
  await story.getByRole("button", { expanded: false }).first().click();
  await story.getByText(still).first().waitFor();
  await quiet();
  await shot("history", { caption: "History keeps every hand-over", highlight: story });
};

export default flow;
