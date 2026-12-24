import { randomUUID } from "node:crypto";
import { mustCommand, readAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";

type Summary = { waitingApproval: number; openWorkOrders: number; repairsCounted: number; repairCost: { amountMinor: string | number; workOrders: number } };
type WorkOrder = { id: string; number: number; status: string; description: string; rejectReason: string | null; rejectedBy: { displayName: string } | null };

/**
 * #751, a refused work order, as the admin who refuses it. Arranges through the
 * real commands: Direction holds work orders above 100,000 FCFA for approval,
 * and the technician opens one on VH003 at 300,000. The admin refuses it from
 * Maintenance › Work orders with a reason, then:
 * - the open sheet shows "Request rejected" in place right after Reject, and
 *   again when reopened: the reason, Rejected by <admin>, Rejected on, with the
 *   block's top above every other block of the sheet body on screen;
 * - the "Rejected" filter lists only refused orders, as many as the API;
 * - the list row shows "Rejected" and the reason;
 * - VH003's Maintenance tab shows the same on the row and on the panel (the
 *   refusal on top there too);
 * - the maintenance totals end where they started: the 300,000 counts nowhere.
 * Mutates the slot (a threshold, a work order); reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:refused-work-order --role admin --lang en|fr
 */
const flow: DriveScript = async ({ page, account, t, nav, shot, quiet, log, apiGet, state }) => {
  const reason = "Proof 751 refused";
  const description = `Proof 751: rebuild the gearbox (${new Date().toISOString().slice(11, 19)})`;
  const wrong: string[] = [];
  const summary = async () => (await apiGet("/v1/maintenance/summary")).body as Summary;

  const assets = await apiGet("/v1/assets?search=VH003");
  const truck = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find((a) => a.assetCode === "VH003");
  if (truck === undefined) throw new Error(`GET /v1/assets?search=VH003 → ${assets.status}`);

  // Arrange: the threshold (Direction), then the 300,000 order (the technician).
  const start = await summary();
  await mustCommand(state, "director", "update-approval-threshold", { commandType: "create-work-order", amountMaxMinor: 100_000 });
  const workOrderId = randomUUID();
  await mustCommand(state, "technician", "create-work-order", {
    workOrderId,
    assetId: truck.id,
    description,
    expectedCostMinor: 300_000,
    currency: "XAF",
  });
  const created = (await readAs(state, "technician", `/v1/work-orders/${workOrderId}`)).body as WorkOrder;
  const orderRef = `work order #${created.number}`;
  const totals = (s: Summary) =>
    `waiting ${s.waitingApproval}, open ${s.openWorkOrders}, repairs ${s.repairsCounted}, repair cost ${s.repairCost.amountMinor} over ${s.repairCost.workOrders}`;
  const held = await summary();
  log(`arranged: threshold 100,000; ${orderRef} at 300,000 is ${created.status}; totals ${totals(start)} → ${totals(held)}`);
  if (created.status !== "SUBMITTED") throw new Error(`${orderRef} is ${created.status}, expected SUBMITTED (held for approval)`);

  // Refuse it from the work-order sheet.
  await nav("/maintenance/work-orders");
  await page.locator("[data-slot='data-table']").first().waitFor();
  await quiet();
  const row = page.locator("[data-slot='data-table'] tbody tr").filter({ hasText: description });
  await row.locator("button[aria-haspopup='dialog']").first().click();
  const sheet = page.getByRole("dialog").filter({ hasText: description }).first();
  await sheet.waitFor();
  const rejectLabel = t("Rejeter l'ordre de travail", "Reject work order");
  await sheet.getByRole("button", { name: rejectLabel, exact: true }).click();
  // The dialog's field reads "Reason" ("Motif"); the matrix's "Rejection reason" is the record's field name.
  const form = page.getByRole("dialog", { name: rejectLabel });
  await form.getByLabel(t("Motif", "Reason")).fill(reason);
  await shot("reject-dialog", { caption: `${account.displayName} refuses ${orderRef} with a reason`, highlight: form });
  await form.getByRole("button", { name: rejectLabel, exact: true }).click();
  await form.waitFor({ state: "hidden", timeout: 15_000 });
  await quiet();
  const after = (await apiGet(`/v1/work-orders/${workOrderId}`)).body as WorkOrder;
  log(`api: ${orderRef} is ${after.status}, reason "${after.rejectReason}", by ${after.rejectedBy?.displayName}`);
  if (after.status !== "REJECTED") throw new Error(`${orderRef} is ${after.status} after Reject work order`);

  // "At the top" is where it renders, not DOM order: the body is the nearest ancestor
  // holding another visible block, and the refusal's top must not sit below any of them.
  const checkRefusal = async (where: string, scope: ReturnType<typeof page.locator>) => {
    const section = scope.locator(`section[aria-label="${t("Demande rejetée", "Request rejected")}"]`).first();
    const shown = await section.waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false,
    );
    if (!shown) {
      wrong.push(`${where}: no "Request rejected" section`);
      return;
    }
    // No named helpers inside evaluate: tsx wraps them in __name, which the page does not define.
    const layout = await section.evaluate((el) => {
      const shown = [...document.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0);
      let block: Element = el;
      let body = el.parentElement;
      while (body !== null && [...body.children].filter((child) => shown.includes(child)).length < 2) {
        block = body;
        body = body.parentElement;
      }
      const top = el.getBoundingClientRect().top;
      const others = [...(body?.children ?? [])]
        .filter((child) => child !== block && shown.includes(child))
        .map((child) => ({
          name: `${child.tagName.toLowerCase()} "${(child.getAttribute("aria-label") ?? child.textContent ?? "").trim().slice(0, 30)}"`,
          top: Math.round(child.getBoundingClientRect().top),
        }));
      return { top: Math.round(top), others };
    });
    const above = layout.others.filter((other) => other.top < layout.top);
    const text = (await section.textContent()) ?? "";
    const by = (await section.locator("dt", { hasText: t("Rejeté par", "Rejected by") }).locator("xpath=following-sibling::dd").textContent())?.trim();
    const at = (await section.locator("dt", { hasText: t("Rejeté le", "Rejected on") }).locator("xpath=following-sibling::dd").textContent())?.trim();
    log(
      `${where}: refusal top ${layout.top}px; other blocks ${layout.others.map((o) => `${o.name} at ${o.top}px`).join(", ")}; ` +
        `text "${text}"; by "${by}"; on "${at}"`,
    );
    if (layout.others.length === 0) wrong.push(`${where}: no other block beside the refusal to place it against`);
    if (above.length > 0) wrong.push(`${where}: the refusal (top ${layout.top}px) sits below ${above.map((o) => `${o.name} at ${o.top}px`).join(", ")}`);
    if (!text.includes(reason)) wrong.push(`${where}: the refusal does not give the reason`);
    if (by !== account.displayName) wrong.push(`${where}: Rejected by "${by}", expected "${account.displayName}"`);
    if (at === undefined || !/\d{1,2}:\d{2}/.test(at)) wrong.push(`${where}: Rejected on "${at}" has no time`);
    await shot(`refusal-${where.replace(/\W+/g, "-")}`, { caption: `${where}: the refusal, who and when come first`, highlight: section });
  };

  // The sheet stays open on the row it refused: the refusal must show there at once, then again when reopened from the list.
  const stillOpen = (await sheet.count()) > 0 && (await sheet.isVisible());
  log(`after Reject: the sheet is ${stillOpen ? "still open" : "closed"}`);
  if (!stillOpen) wrong.push("after Reject the work-order sheet closed, so the refusal never showed in place");
  else await checkRefusal("work-order sheet right after Reject", sheet);
  const closeDialogs = async () => {
    for (let i = 0; i < 3 && (await page.getByRole("dialog").count()) > 0; i += 1) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
  };
  await closeDialogs();
  await row.locator("button[aria-haspopup='dialog']").first().click();
  await sheet.waitFor();
  await quiet();
  await checkRefusal("work-order sheet", sheet);
  await closeDialogs();

  // A link to the refused orders: the bar has no chip for them, so the address adds its own, pressed.
  const rejectedWord = t("Rejeté", "Rejected");
  await nav("/maintenance/work-orders?status=REJECTED");
  await page.getByRole("radiogroup").first().getByRole("radio", { name: new RegExp(`^${rejectedWord}`), checked: true }).waitFor();
  await quiet();
  const rows = page.locator("[data-slot='data-table'] tbody tr");
  const rowTexts = await rows.allTextContents();
  const notRejected = rowTexts.filter((text) => !text.includes(rejectedWord));
  const apiRejected = ((await apiGet("/v1/work-orders?status=REJECTED")).body as { items?: WorkOrder[] }).items ?? [];
  const ourRow = rows.filter({ hasText: description });
  const ourText = (await ourRow.textContent()) ?? "";
  const reasonTitle = await ourRow.locator(`span[title="${reason}"]`).count();
  await shot("rejected-filter", { caption: `Rejected filter: ${rowTexts.length} refused ${rowTexts.length === 1 ? "order" : "orders"}; ${orderRef} shows its reason`, highlight: ourRow });
  log(`Rejected filter: ${rowTexts.length} rows (API ${apiRejected.length}), not Rejected ${notRejected.length}; ${orderRef} row has the reason ${ourText.includes(reason)} (title ${reasonTitle})`);
  if (rowTexts.length !== apiRejected.length) wrong.push(`the Rejected filter lists ${rowTexts.length}, the API ${apiRejected.length}`);
  if (notRejected.length > 0) wrong.push(`${notRejected.length} rows under Rejected are not Rejected`);
  if (!ourText.includes(rejectedWord) || !ourText.includes(reason)) wrong.push(`the ${orderRef} row reads "${ourText}"`);

  // VH003's Maintenance tab: the row, then the panel.
  await nav(`/assets/${truck.id}/maintenance`);
  const doneToggle = page.getByRole("button", { name: new RegExp(`^${t("Terminé", "Done")}`) }).first();
  await doneToggle.waitFor();
  if ((await doneToggle.getAttribute("aria-expanded")) !== "true") await doneToggle.click();
  const tabRow = page.getByRole("listitem").filter({ hasText: description }).first();
  await tabRow.waitFor();
  await quiet();
  const tabText = (await tabRow.textContent()) ?? "";
  await shot("vehicle-row", { caption: `VH003 › Maintenance: ${orderRef} reads Rejected with its reason`, highlight: tabRow });
  log(`VH003 row: "${tabText}"`);
  if (!tabText.includes(rejectedWord) || !tabText.includes(reason)) wrong.push(`the VH003 row reads "${tabText}"`);
  await nav(`/assets/${truck.id}/maintenance?panel=work_order:${workOrderId}`);
  const panel = page.getByRole("dialog").filter({ hasText: description }).first();
  await panel.waitFor();
  await quiet();
  await checkRefusal("VH003 panel", panel);

  // The 300,000 counts in no total.
  const end = await summary();
  log(`maintenance totals: start ${totals(start)}; held ${totals(held)}; end ${totals(end)}`);
  if (String(end.repairCost.amountMinor) !== String(start.repairCost.amountMinor) || end.repairCost.workOrders !== start.repairCost.workOrders || end.repairsCounted !== start.repairsCounted) {
    wrong.push(`repair totals moved: ${totals(start)} → ${totals(end)}`);
  }
  if (end.waitingApproval !== start.waitingApproval || end.openWorkOrders !== start.openWorkOrders) wrong.push(`waiting/open counts did not return: ${totals(start)} → ${totals(end)}`);

  if (wrong.length > 0) throw new Error(`the refused work order is wrong: ${wrong.join(" | ")}`);
};

export default flow;
