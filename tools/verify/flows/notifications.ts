import { randomUUID } from "node:crypto";
import { mustCommand, readAs } from "../arrange.js";
import type { DriveScript } from "../browser.js";

type Notice = { id: string; event: string; entityId: string; status: "UNREAD" | "READ" | "SETTLED" };
type WorkOrder = { id: string; number: number; status: string; rowVersion: number };

/**
 * #756, the bell. Arranges through the real commands: Direction holds work
 * orders above 100,000 FCFA, the technician opens two on VH003, and the admin
 * refuses the second with a reason. Then:
 * - `--role technician`: the bell counts the refusal, its row gives the reason,
 *   and opening it lands on that work order and lowers the count by one;
 * - `--role director`: the bell counts the order that still waits, says the
 *   refused one needs nothing more, and so does the first once the admin approves it.
 * Ends on `GET /v1/notifications`. Mutates the slot; reset with `pnpm verify up --reseed`.
 * Run: pnpm verify drive flow:notifications --role technician|director [--viewport 390x844]
 */
const flow: DriveScript = async ({ page, account, t, nav, shot, quiet, log, apiGet, state }) => {
  const director = account.role === "DIRECTOR";
  if (!director && account.role !== "TECHNICIAN") throw new Error("run as technician or director");
  const reason = t("Demandez d'abord un deuxième devis.", "Get a second quote first.");
  const notices = async () => ((await apiGet("/v1/notifications")).body as { items: Notice[] }).items;
  const unread = async () => ((await apiGet("/v1/notifications/count")).body as { unread: number }).unread;
  const about = async (recordId: string) => (await notices()).find((notice) => notice.entityId === recordId);

  const assets = (await readAs(state, "admin", "/v1/assets?search=VH003")).body as { items: Array<{ id: string; assetCode: string }> };
  const truck = assets.items.find((asset) => asset.assetCode === "VH003");
  if (truck === undefined) throw new Error("no VH003");
  await mustCommand(state, "director", "update-approval-threshold", { commandType: "create-work-order", amountMaxMinor: 100_000 });
  const open = async (description: string, expectedCostMinor: number) => {
    const workOrderId = randomUUID();
    await mustCommand(state, "technician", "create-work-order", { workOrderId, assetId: truck.id, description, expectedCostMinor, currency: "XAF" });
    return (await readAs(state, "admin", `/v1/work-orders/${workOrderId}`)).body as WorkOrder;
  };
  const waiting = await open(t("Refaire les freins avant", "Rebuild the front brakes"), 300_000);
  const refused = await open(t("Remplacer la boîte de vitesses", "Replace the gearbox"), 850_000);
  await mustCommand(state, "admin", "reject-work-order", { workOrderId: refused.id, reason }, refused.rowVersion);

  const bell = page.locator("header").getByRole("button", { name: /^Notifications/ });
  const openBell = async () => {
    await nav("/");
    await page.reload();
    await bell.waitFor();
    await quiet();
    const count = await unread();
    const name = await bell.getAttribute("aria-label");
    if (!(name ?? "").includes(String(count))) throw new Error(`the bell says "${name}", the API ${count} unread`);
    await shot("bell-closed", { caption: `The bell counts ${count}`, highlight: bell });
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    await panel.waitFor();
    await quiet();
    return { panel, count };
  };
  const row = (panel: ReturnType<typeof page.getByRole>, title: string, workOrder: WorkOrder) =>
    panel.getByRole("listitem").filter({ hasText: title }).filter({ hasText: String(workOrder.number).padStart(4, "0") });
  const width = async () => {
    const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if ((scroll ?? 0) > (client ?? 0)) throw new Error(`the page scrolls sideways: ${scroll} > ${client}`);
  };

  const { panel, count } = await openBell();
  await width();
  const target = director ? waiting : refused;
  const title = director ? t("Ordre de travail à approuver", "Work order to approve") : t("Ordre de travail rejeté", "Work order rejected");
  const notice = row(panel, title, target);
  await notice.waitFor();
  await shot("bell-open", { caption: director ? "What waits for Direction" : "What was refused, and why" });
  if (!director && !((await notice.textContent()) ?? "").includes(reason)) throw new Error("the refusal does not give its reason");
  if (director) {
    const done = await row(panel, title, refused).textContent();
    if (!(done ?? "").includes(t("Plus rien à faire", "Nothing left to do"))) throw new Error(`the refused order still asks Direction: "${done}"`);
  } else if ((await about(waiting.id)) !== undefined) {
    throw new Error("the technician was told about their own request");
  }

  await notice.getByRole("link").click();
  await page.waitForURL((url) => url.href.includes(target.id) || decodeURIComponent(url.href).includes(target.id));
  await quiet();
  await shot("record-opened", { caption: "The notice opens its work order" });
  const read = await about(target.id);
  const left = await unread();
  log(`${account.displayName}: ${count} unread, ${left} after opening ${target.number}; the notice is ${read?.status}`);
  if (read?.status !== "READ") throw new Error(`the notice is ${read?.status}, expected READ`);
  if (left !== count - 1) throw new Error(`${left} unread, expected ${count - 1}`);

  if (director) {
    await mustCommand(state, "admin", "approve-work-order", { workOrderId: waiting.id }, waiting.rowVersion);
    const { panel: again } = await openBell();
    const settled = (await row(again, title, waiting).textContent()) ?? "";
    await shot("bell-settled", { caption: "Approved by someone else: the notice says so" });
    if (!settled.includes(t("Plus rien à faire", "Nothing left to do"))) throw new Error(`the approved order still asks: "${settled}"`);
  }
};

export default flow;
