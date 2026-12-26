import { randomUUID } from "node:crypto";
import { mustCommand, readAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";
import { leaveSentForm } from "../report-problem.js";
import { DESKTOP, ONE_PIXEL } from "../sign-in.js";

type Order = { rowVersion: number; status: string; sentBack: { reason: string; open: boolean; artifacts: unknown[] } | null };
type Issue = { id: string; description: string; status: string; sentBack: { reason: string; artifacts: unknown[] } | null };

/**
 * A finished repair refused with a reason and a photo (#764), as the admin.
 * Arranged through the real commands: Direction holds completions above
 * 10,000 FCFA, the technician finishes two repairs on VH001 at 40,000, one for
 * a problem and one planned without any. The admin refuses both from the inbox:
 * - the first order and its problem both show the refusal, and the problem is
 *   first in the inbox, to redo;
 * - the second gets a new problem on VH001 with the same reason and photo;
 * - approving the first one's next completion resolves its problem.
 * Mutates the slot (repairs, and the limit for finishing one, left out of reach); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:refused-repair --role admin --lang en|fr
 */
const refuseRepairs: DriveScript = async ({ page, t, nav, shot, quiet, log, state }) => {
  const stamp = new Date().toISOString().slice(11, 19);
  const what = `${t("Le démarreur tourne dans le vide", "The starter spins without catching")} (${stamp})`;
  const planned = `${t("Vidange et filtres", "Oil change and filters")} (${stamp})`;
  const why = t("Le moteur ne démarre toujours pas à froid", "The engine still does not start cold");
  const leaks = `${t("L'huile fuit sous le carter", "Oil leaks under the sump")} (${stamp})`;
  const phone = { width: 390, height: 844 };

  const fleet = (await readAs(state, "admin", "/v1/assets?search=VH001")).body as { items: Array<{ id: string; assetCode: string }> };
  const truck = fleet.items.find((asset) => asset.assetCode === "VH001");
  if (truck === undefined) throw new Error("VH001 is not in the fleet");

  const order = async (id: string) => (await readAs(state, "admin", `/v1/work-orders/${id}`)).body as Order;
  const problems = async () =>
    ((await readAs(state, "admin", `/v1/issues?assetId=${truck.id}`)).body as { items: Issue[] }).items;
  const finish = async (workOrderId: string) => {
    await mustCommand(state, "technician", "complete-work-order", { workOrderId, currency: "XAF", actualCostMinor: 40_000 }, (await order(workOrderId)).rowVersion);
    const { status } = await order(workOrderId);
    if (status !== "COMPLETION_SUBMITTED") throw new Error(`the finished repair is ${status}, expected COMPLETION_SUBMITTED`);
  };
  const plan = async (description: string, issueId?: string) => {
    const workOrderId = randomUUID();
    await mustCommand(state, "technician", "create-work-order", {
      workOrderId,
      assetId: truck.id,
      description,
      expectedCostMinor: 5_000,
      currency: "XAF",
      ...(issueId === undefined ? {} : { issueId }),
    });
    return workOrderId;
  };

  await mustCommand(state, "director", "update-approval-threshold", { commandType: "complete-work-order", amountMaxMinor: 10_000 });
  const issueId = randomUUID();
  await mustCommand(state, "technician", "report-issue", { issueId, assetId: truck.id, description: what, safetyCritical: false });
  const answering = await plan(what, issueId);
  const alone = await plan(planned);
  await finish(answering);
  await finish(alone);

  const row = (section: string, text: string) =>
    page.locator(`[data-section='${section}'] [data-slot='inbox-row']`).filter({ hasText: text });
  const inbox = async () => {
    await nav("/maintenance");
    await page.locator("[data-slot='inbox-row']").first().waitFor();
    await quiet();
  };
  const refuseLabel = t("Renvoyer à l'atelier", "Send the repair back");
  const refuse = async (text: string, reason: string, label: string) => {
    await row("WAITING", text).getByRole("button", { name: /VH001/ }).click();
    await page.getByRole("menuitem", { name: refuseLabel }).click();
    const form = page.getByRole("dialog", { name: refuseLabel });
    await form.getByLabel(t("Qu'est-ce qui ne va pas ?", "What is still wrong?")).fill(reason);
    await form.locator("input[type=file]").first().setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: ONE_PIXEL });
    await form.getByText("photo.png").waitFor();
    await quiet();
    const canDrive = form.getByText(t("Oui", "Yes"), { exact: true });
    if (await canDrive.isVisible()) await canDrive.click();
    await shot(`${label}-form`, { highlight: form });
    await form.getByRole("button", { name: refuseLabel, exact: true }).click();
    await leaveSentForm({ t }, form);
    await quiet();
  };

  await page.setViewportSize(DESKTOP);
  await inbox();
  await shot("waiting", { caption: "Two finished repairs wait for the Administrator" });
  await refuse(what, why, "refuse");
  await row("SENT_BACK", what).waitFor();
  const refused = await order(answering);
  const reopened = (await problems()).find((issue) => issue.id === issueId);
  if (refused.sentBack?.reason !== why || refused.sentBack.artifacts.length !== 1) throw new Error("the order does not carry the reason and the photo");
  if (reopened?.sentBack?.reason !== why || reopened.sentBack.artifacts.length !== 1) throw new Error("the problem does not carry the refusal");
  log(`the order and its problem (${reopened.status}) both carry the reason and the photo`);
  await shot("sent-back-desktop", { caption: "Refused: first in the inbox, with who and why", highlight: row("SENT_BACK", what) });
  await nav(`/assets/${truck.id}?panel=work_order:${answering}`);
  await page.getByRole("dialog").getByText("photo.png").first().waitFor();
  await quiet();
  await shot("order-panel", { caption: "The repair shows the reason and the photo" });

  await page.setViewportSize(phone);
  await inbox();
  await refuse(planned, leaks, "refuse-planned-phone");
  const created = (await problems()).find((issue) => issue.description === leaks);
  if (created?.sentBack?.artifacts.length !== 1) throw new Error("refusing a repair without a problem did not create one with the photo");
  log(`a new problem on VH001: ${created.status}`);
  await row("SENT_BACK", leaks).waitFor();
  await shot("sent-back-phone", { caption: "A planned repair refused becomes a problem", highlight: row("SENT_BACK", leaks) });

  const approveLabel = t("Approuver la réparation terminée", "Approve the finished repair");
  // The next completion, approved, closes the problem as before.
  await finish(answering);
  await page.reload();
  await inbox();
  await row("WAITING", what).getByRole("button", { name: approveLabel, exact: true }).click();
  const approve = page.getByRole("dialog", { name: approveLabel });
  await approve.waitFor();
  await quiet();
  await shot("approve-phone", { highlight: approve });
  await approve.getByRole("button", { name: approveLabel, exact: true }).click();
  await leaveSentForm({ t }, approve);
  const closed = (await problems()).find((issue) => issue.id === issueId);
  if (closed !== undefined && closed.status !== "RESOLVED") throw new Error(`the problem is ${closed.status} after approval`);
  log("approved: the problem is resolved");
  await inbox();
  await shot("after-approval-phone", { caption: "Approved: the problem leaves the inbox" });
};

/** No command takes a limit away, so it ends above any repair: a flow after this one finds its repairs finished without a yes. */
const flow: DriveScript = async (tools) => {
  try {
    await refuseRepairs(tools);
  } finally {
    await mustCommand(tools.state, "director", "update-approval-threshold", { commandType: "complete-work-order", amountMaxMinor: 100_000_000 });
  }
};

export default flow;
