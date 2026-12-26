import { openSidebar, type DriveScript } from "../browser.js";
import { leaveSentForm } from "../report-problem.js";

type Part = { id: string; name: string; onHand: Array<{ branchCode: string; quantity: number }> };
type Count = {
  id: string;
  status: string;
  item: { id: string; name: string };
  countedQuantity: number;
  systemQuantity: number;
  differenceQuantity: number;
  reasonCode: string | null;
  countedBy: { principalId: string | null; displayName: string | null };
  decidedBy: { displayName: string | null } | null;
  adjustmentMovementId: string | null;
};
type Movement = {
  id: string;
  kind: string;
  quantity: number;
  count?: { reasonCode: string | null; countedBy: { displayName: string | null }; approvedBy: { displayName: string | null } | null } | null;
};

/**
 * Count the store and adjust it with an Administrateur's approval (#759).
 * Preconditions after `pnpm verify up --reseed`: Stock on for transports-ngwa
 * (`pnpm --filter @routiq/api entitlement --workspace transports-ngwa
 * --enable-module INVENTORY --reason "test"` against the slot's database) and a part
 * "Filtre à huile" with 9 in Douala's store (`create-inventory-item`, then
 * `receive-stock` 9 at 5 000, through `pnpm verify api`).
 *
 * As the counter (`--role admin`, or `technician`): Stock › Counts → Count an item →
 * "fil" picks Filtre à huile; the form shows the system's 9 → 7 → the
 * difference reads −2 and the count waits for approval; saving without a
 * reason asks for one → Lost → saved: the form says who approves it, then
 * closes. Stock › Counts lists it under To approve, the balance is still 9 (`GET /v1/inventory-items/:id`), and the
 * counter gets no Approve or Reject on their own count.
 *
 * As Direction (`--role director`), after an Administrateur's count: To
 * approve → Approve count → the dialog shows counted 7, system 9, in store 9,
 * the store changes by −2 → approved; the balance is 7; the item's
 * history shows the count, the reason, who counted and who approved
 * (`…/movements?group=COUNTS`).
 * Desktop or `--viewport 390x844`, fr or en. Mutates the slot.
 * Run: pnpm verify drive flow:stock-counts --role admin --lang en --reel
 *      pnpm verify drive flow:stock-counts --role director --lang en --reel
 */
const flow: DriveScript = async ({ page, t, shot, quiet, log, apiGet, nav, account }) => {
  const items = await apiGet(`/v1/inventory-items?q=${encodeURIComponent("filtre a huile")}`);
  const found = ((items.body as { items?: Array<{ id: string; name: string }> }).items ?? []).find((c) => c.name === "Filtre à huile");
  if (found === undefined) throw new Error(`GET /v1/inventory-items → ${items.status}, no Filtre à huile (see the preconditions)`);
  const balance = async () => {
    const part = (await apiGet(`/v1/inventory-items/${found.id}`)).body as Part;
    return part.onHand.filter((store) => store.branchCode === "DLA").reduce((sum, store) => sum + store.quantity, 0);
  };
  const waiting = async () =>
    (((await apiGet("/v1/stock/counts?status=SUBMITTED")).body as { items?: Count[] }).items ?? []).filter(
      (count) => count.item.id === found.id,
    );
  const me = (await apiGet("/v1/me")).body as { principalId: string };

  const openStock = async () => {
    await (await openSidebar(page)).getByRole("link", { name: "Stock", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Stock" }).waitFor();
  };

  if (account.role !== "DIRECTOR") {
    // 1. The counter counts 7 where the system says 9.
    const before = await balance();
    if (before !== 9) throw new Error(`Douala holds ${before} Filtre à huile, the flow needs 9 (see the preconditions)`);
    await openStock();
    await page.locator("[data-slot='module-page-tabs']").getByRole("tab", { name: t("Inventaires", "Counts") }).click();
    await page.getByRole("button", { name: t("Compter un article", "Count an item"), exact: true }).first().click();
    const form = page.getByRole("dialog", { name: t("Compter un article", "Count an item") });
    await form.waitFor();
    const picker = form.getByLabel(t("Article", "Item"), { exact: false }).first();
    await picker.click();
    await picker.pressSequentially("fil", { delay: 120 });
    await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
    // The shell may span every branch: the store counted is Douala's.
    const douala = form.getByText("Douala", { exact: true });
    if (await douala.isVisible()) await douala.click();
    const shelf = form.getByLabel(t("Compté sur l'étagère", "Counted on the shelf"), { exact: false });
    await shelf.waitFor();
    const system = form.locator("[data-slot='count-system']");
    if ((await system.count()) !== 0) throw new Error("the system's number shows before the shelf is counted");
    await shelf.fill("7");
    await system.getByText(/9/).waitFor();
    const difference = form.locator("[data-slot='count-difference']");
    await difference.getByText("−2").waitFor();
    await shot("count-difference", {
      caption: "Count an item: the system says 9 Filtre à huile in Douala's store, 7 are on the shelf, the difference is −2 and waits for approval",
      highlight: form,
    });
    await form.getByRole("button", { name: t("Enregistrer l'inventaire", "Save the count"), exact: true }).click();
    const asked = form.getByText(t("Le comptage diffère du système : choisissez un motif.", "The count differs from the system: choose a reason.")).first();
    await asked.waitFor();
    await shot("reason-asked", { caption: "Saving without a reason: the form asks why the count differs", highlight: form });
    await form.getByRole("combobox", { name: new RegExp(t("Motif de l'écart", "Reason for the difference")) }).click();
    await page.getByRole("option", { name: t("Perdu", "Lost"), exact: true }).click();
    await form.getByRole("button", { name: t("Enregistrer l'inventaire", "Save the count"), exact: true }).click();
    await form.locator("form").waitFor({ state: "detached" });
    await shot("count-saved", { caption: "Saved: the form says who approves the count, and stays until it is closed" });
    await leaveSentForm({ t }, form);
    await quiet();

    await nav("/stock/counts");
    const row = page.getByText("Filtre à huile").first();
    await row.waitFor();
    await quiet();
    await shot("counts-waiting", {
      caption: "Stock › Counts, To approve: Filtre à huile, 7 counted, system 9, −2, Lost. The counter has no Approve or Reject on their own count",
    });
    const mine = (await waiting()).find((count) => count.countedBy.principalId === me.principalId);
    if (mine === undefined || mine.countedQuantity !== 7 || mine.systemQuantity !== 9 || mine.reasonCode !== "LOST") {
      throw new Error("no waiting count of 7 against 9 with reason LOST by this account");
    }
    await page.getByRole("button", { name: "Filtre à huile", exact: true }).first().click();
    const opened = page.getByRole("dialog").first();
    await opened.waitFor();
    if ((await opened.locator("[data-slot='count-decision-facts']").count()) !== 0) throw new Error("the counter is offered a decision on their own count");
    await opened.getByRole("button", { name: t("Fermer", "Close") }).first().click();
    const after = await balance();
    if (after !== 9) throw new Error(`the balance moved to ${after} before approval`);
    log(`api cross-check: count ${mine.id} SUBMITTED, 7 vs 9, LOST; Douala still ${after}; no decision offered to the counter`);
    return;
  }

  // 2. Direction approves an Administrateur's count.
  const pending = (await waiting())[0];
  if (pending === undefined) throw new Error("no count of Filtre à huile waits (run the flow as admin first)");
  await openStock();
  await nav("/stock/counts");
  await page.getByText("Filtre à huile").first().waitFor();
  await quiet();
  await shot("director-counts-waiting", {
    caption: `Direction opens the counts to approve: ${pending.countedBy.displayName ?? "the Administrator"}'s count of Filtre à huile, 7 against 9`,
  });
  await page.getByRole("button", { name: "Filtre à huile", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: t("Approuver l'inventaire", "Approve count") });
  await dialog.waitFor();
  await dialog.locator("[data-slot='count-decision-change']").waitFor();
  await shot("approve-dialog", {
    caption: "Approve count: counted 7, system 9 at the count and 9 now, Lost; the store changes by −2 to 7",
    highlight: dialog,
  });
  await dialog.getByRole("button", { name: t("Approuver l'inventaire", "Approve the count"), exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await quiet();
  await shot("approved", { caption: "Approved: the count leaves To approve and the store is adjusted" });

  const after = await balance();
  if (after !== 7) throw new Error(`after approval Douala holds ${after}, not 7`);
  const history = ((await apiGet(`/v1/inventory-items/${found.id}/movements?group=COUNTS`)).body as { items?: Movement[] }).items ?? [];
  const adjustment = history.find((movement) => movement.kind === "ADJUSTMENT" && movement.quantity === -2);
  if (adjustment?.count?.approvedBy?.displayName == null || adjustment.count.reasonCode !== "LOST") {
    throw new Error("the item's history has no −2 adjustment with its reason and approver");
  }
  log(
    `api cross-check: Douala 9 → ${after}; adjustment ${adjustment.id} −2, LOST, counted by ${adjustment.count.countedBy.displayName}, approved by ${adjustment.count.approvedBy.displayName}`,
  );

  await nav("/stock/parts");
  const find = page.getByLabel(t("Trouver ou ajouter un article", "Find or add an item"));
  await find.click();
  await find.pressSequentially("fil", { delay: 120 });
  await page.getByRole("option", { name: /Filtre à huile/ }).first().click();
  const counts = page.locator("[data-slot='item-history']");
  await counts.waitFor();
  await counts.getByText(t("Perdu", "Lost")).first().waitFor();
  await counts.scrollIntoViewIfNeeded();
  await quiet();
  await shot("item-history", {
    caption: "The item's history: a count corrected it by −2, Lost, counted by the Administrator and approved by Direction",
    highlight: counts,
  });
};

export default flow;
