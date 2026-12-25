import { openSidebar, type DriveScript } from "../browser.js";
import { openListRow } from "../list-row.js";

/**
 * VH003 Maintenance tab → create a work order from the open bodywork problem →
 * complete it with a repair cost. Reads the order back as COMPLETED with the cost.
 * Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:work-order --role technician --lang en
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet }) => {
  const assets = await apiGet("/v1/assets?search=VH003");
  const asset = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find((a) => a.assetCode === "VH003");
  if (asset === undefined) throw new Error(`GET /v1/assets?search=VH003 → ${assets.status}`);
  const issues = await apiGet(`/v1/issues?assetId=${asset.id}`);
  const issue = ((issues.body as { items?: Array<{ id: string; number: number; status: string; safetyCritical: boolean; description?: string }> }).items ?? []).find(
    (i) => i.status === "OPEN" && !i.safetyCritical,
  );
  if (issue === undefined) throw new Error("no open, non-safety-critical problem on VH003 (reseed?)");
  // Rows name records by number (#608): PRB-0002, PB-0002 in French.
  const issueRef = `${t("PB", "PRB")}-${String(issue.number).padStart(4, "0")}`;
  log(`problem ${issueRef}: ${issue.description ?? ""}`);

  await (await openSidebar(page)).getByRole("link", { name: t("Camions", "Trucks") }).click();
  await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Liste", "List") }).click();
  await openListRow(page, "VH003");
  await page.getByRole("heading", { level: 1, name: "VH003" }).waitFor();
  await page
    .getByRole("navigation", { name: t("Sections du camion", "Truck sections") })
    .getByRole("tab", { name: /^Maintenance/ })
    .click();
  await page.waitForURL((url) => url.pathname.endsWith("/maintenance"));
  await quiet();

  await page.getByRole("button", { name: new RegExp(`^${t("Actions pour", "Actions for")} .*${issueRef}`) }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${t("Planifier la réparation", "Plan the repair")}`) }).click();
  let dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByLabel(t("Qu'est-ce qu'il faut réparer ?", "What has to be repaired?")).fill("Refit the rear mudguard bracket");
  await dialog.getByLabel(t("Coût prévu", "Expected cost")).fill("60000");
  await shot("new-work-order", { caption: "A work order is created from the reported problem" });
  await dialog.getByRole("button", { name: t("Planifier la réparation", "Plan the repair") }).click();
  await page.getByText(t("Réparation planifiée", "Repair planned")).first().waitFor();
  await quiet();
  await shot("work-order-opened", { caption: "The work order is open, and the form says who acts next" });

  const orders = await apiGet(`/v1/work-orders?assetId=${asset.id}`);
  const order = ((orders.body as { items?: Array<{ id: string; number: number; status: string; issue: { id: string } | null }> }).items ?? []).find((o) => o.issue?.id === issue.id);
  if (order === undefined) throw new Error("the new work order is not in GET /v1/work-orders");
  const orderRef = `${t("OT", "WO")}-${String(order.number).padStart(4, "0")}`;
  log(`work order ${orderRef} is ${order.status}`);
  // Opening the order leaves the problem's record panel open on top of the tab.
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()) > 0; i += 1) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }

  await page.getByRole("button", { name: new RegExp(`^${t("Actions pour", "Actions for")} .*${orderRef}`) }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${t("Terminer la réparation", "Finish the repair")}`) }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel(t("Ce qui a été fait", "What was done")).fill("Bracket replaced, mudguard refitted");
  await dialog.getByRole("group", { name: t("Le problème est-il réglé ?", "Is the problem fixed?") }).getByText(t("Oui", "Yes"), { exact: true }).click();
  await dialog.getByLabel(t("Combien a coûté la réparation ?", "How much did the repair cost?")).fill("55000");
  const whoPaid = dialog.getByRole("group", { name: t("Qui a payé ?", "Who paid?") });
  await whoPaid.getByText(t("Pas encore payé", "Not paid yet"), { exact: true }).click();
  await shot("complete-with-cost", { caption: "Completing asks for the cost and who paid it: 55 000 FCFA, the garage waits" });
  await dialog.getByRole("button", { name: t("Terminer la réparation", "Finish the repair") }).click();
  await page.getByText(new RegExp(`^${t("Réparation terminée", "Repair finished")}`)).first().waitFor();
  await quiet();
  await shot("work-order-completed", { caption: "The work order is completed with its cost booked" });

  const after = await apiGet(`/v1/work-orders/${order.id}`);
  const done = after.body as { status?: string; actualCostMinor?: number | null; costOutcome?: string | null };
  if (after.status !== 200 || !["COMPLETED", "COMPLETION_SUBMITTED"].includes(done.status ?? "")) throw new Error(`work order is ${done.status ?? after.status}`);
  if (done.actualCostMinor !== 55_000) throw new Error(`actual cost is ${String(done.actualCostMinor)}, expected 55000`);
  log(`api cross-check: ${orderRef} ${done.status}, actual cost ${done.actualCostMinor} XAF, cost outcome ${done.costOutcome ?? "?"}`);
};

export default flow;
