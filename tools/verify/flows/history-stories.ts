import { randomUUID } from "node:crypto";
import { mustCommand, readAs } from "../arrange.js";
import type { DriveContext, DriveScript } from "../browser.js";

interface Story {
  id: string;
  kind: string;
  state: string | null;
  spentMinor: number | null;
  spentToApproveMinor: number | null;
  lineCount: number;
  root: { entityType: string; entityId: string };
  params: Record<string, unknown>;
}

const PROBLEM = "Freins qui chauffent en descente";

/**
 * A vehicle's History told as stories (#886, #852). VH001 gets one repair from
 * start to end, arranged by the roles that do each step: the driver reports,
 * the Administrateur opens it, the Technicien takes 2 × Filtre à huile and
 * finishes, the Administrateur records the cost and puts it back on the road,
 * and one more cost the Technicien records waits for approval.
 * The tab shows it as one closed block; it opens on its steps with the parts
 * and their store; the amount is there for the roles the server sends it to.
 * Then the filters, and the same lines in a record's own history.
 * Preconditions after `pnpm verify up --reseed`: Stock on for transports-ngwa
 * (`pnpm --filter @routiq/api entitlement --workspace transports-ngwa
 * --enable-module INVENTORY --reason "test"` against the slot's database).
 * Any role, fr or en, desktop or `--viewport 360x780`. The first run writes
 * the repair, the next ones read it.
 * Needs VH001 on the road with no open problem: reseed after another flow grounded it.
 * Run: pnpm verify drive flow:history-stories --role admin
 */
const flow: DriveScript = async (ctx) => {
  const { page, t, shot, quiet, log, apiGet, nav } = ctx;
  const assets = await apiGet("/v1/assets?search=VH001");
  const vehicle = ((assets.body as { items?: Array<{ id: string; assetCode: string }> }).items ?? []).find((a) => a.assetCode === "VH001");
  if (vehicle === undefined) throw new Error(`GET /v1/assets?search=VH001 → ${assets.status}, no VH001`);
  await arrangeRepair(ctx, vehicle.id);

  const read = await apiGet(`/v1/assets/${vehicle.id}/stories?limit=20`);
  const stories = (read.body as { items?: Story[] }).items ?? [];
  const story = stories.find((candidate) => candidate.params["description"] === PROBLEM);
  if (story === undefined) throw new Error(`GET /v1/assets/:id/stories → ${read.status}, no story "${PROBLEM}"`);
  log(`api: ${stories.length} stories; "${PROBLEM}" ${story.state}, ${story.lineCount} lines, spent ${String(story.spentMinor)}, to approve ${String(story.spentToApproveMinor)}`);

  await nav(`/assets/${vehicle.id}/history`);
  const blocks = page.getByTestId("history-story");
  await blocks.first().waitFor();
  await quiet();
  const block = blocks.filter({ hasText: PROBLEM });
  if ((await block.count()) !== 1) throw new Error(`the repair is ${await block.count()} blocks, not 1`);
  if ((await block.getByTestId("history-line").count()) !== 0) throw new Error("the repair starts open");
  const waits = new RegExp(t("dont 310.000.FCFA à approuver", "of which 310.000.FCFA to approve"));
  if (waits.test(await block.innerText()) !== (story.spentToApproveMinor !== null)) {
    throw new Error("the block and the server disagree on the money still to approve");
  }
  await shot("closed", {
    caption: "The whole repair is one closed block: where it stands, who, when, and how much of its cost waits",
    highlight: block,
  });

  await block.getByRole("button").first().click();
  await block.getByTestId("history-line").first().waitFor();
  await quiet();
  const lines = await block.getByTestId("history-line").count();
  if (lines !== story.lineCount) throw new Error(`${lines} lines on screen, ${story.lineCount} from the server`);
  const text = (await block.innerText()).replace(/\s+/g, " ");
  const parts = text.includes("Filtre à huile");
  if (parts === ["DRIVER", "CASHIER"].includes(ctx.account.role)) {
    throw new Error(`${ctx.account.role} ${parts ? "sees" : "does not see"} the parts`);
  }
  // The expected cost is no secret on a repair; what was spent is.
  if (story.spentMinor === null && /[−+][\d ]+FCFA|9 200|310 000/.test(text)) throw new Error("money spent shows to a role the server sends none");
  await shot("open", { caption: "It opens on its steps, parts and store included", highlight: block });

  const more = page.getByRole("button", { name: new RegExp(`^${t("Filtres", "Filters")}`) });
  if (await more.isVisible()) {
    await more.click();
    await page.getByRole("combobox", { name: t("Type", "Type") }).waitFor();
    await shot("filters", { caption: "Kind, person and dates in the list's Filters" });
    await page.keyboard.press("Escape");
  }
  await nav(`/assets/${vehicle.id}/history?kind=MAINTENANCE`);
  await quiet();
  await shot("one-kind", { caption: "One kind at a time, the choice kept in the address" });
};

async function arrangeRepair({ state, log }: DriveContext, assetId: string): Promise<void> {
  const told = await readAs(state, "admin", `/v1/assets/${assetId}/stories?limit=50`);
  if (((told.body as { items?: Story[] }).items ?? []).some((story) => story.params["description"] === PROBLEM)) return;
  const today = new Date().toISOString().slice(0, 10);

  const found = await readAs(state, "admin", `/v1/inventory-items?q=${encodeURIComponent("filtre a huile")}`);
  let itemId = ((found.body as { items?: Array<{ id: string; name: string }> }).items ?? []).find((item) => item.name === "Filtre à huile")?.id;
  if (itemId === undefined) {
    itemId = randomUUID();
    await mustCommand(state, "admin", "create-inventory-item", { id: itemId, name: "Filtre à huile", unit: "PIECE" });
    await mustCommand(state, "admin", "record-opening-stock", {
      movementId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity: 10,
      unitPriceMinor: 4_600,
      economicDate: today,
    });
  }

  const issueId = randomUUID();
  const workOrderId = randomUUID();
  await mustCommand(state, "driver", "report-issue", { issueId, assetId, description: PROBLEM, safetyCritical: true });
  const order = await mustCommand(state, "admin", "create-work-order", {
    workOrderId,
    assetId,
    issueId,
    description: "Refaire les freins avant",
    expectedCostMinor: 45_000,
  });
  await mustCommand(state, "technician", "issue-stock", {
    movementId: randomUUID(),
    entryId: randomUUID(),
    itemId,
    quantity: 2,
    economicDate: today,
    workOrderId,
  });
  await mustCommand(state, "admin", "record-expense", {
    entryId: randomUUID(),
    branchCode: "DLA",
    categoryCode: "REPAIRS",
    economicDate: today,
    amountMinor: 45_000,
    paymentMethod: "CASH",
    postings: [{ assetId, workOrderId, amountMinor: 45_000 }],
  });
  await mustCommand(state, "technician", "record-expense", {
    entryId: randomUUID(),
    branchCode: "DLA",
    categoryCode: "REPAIRS",
    economicDate: today,
    amountMinor: 310_000,
    paymentMethod: "CASH",
    postings: [{ assetId, workOrderId, amountMinor: 310_000 }],
  });
  await mustCommand(
    state,
    "technician",
    "complete-work-order",
    { workOrderId, summary: "Plaquettes et disques avant changés" },
    order["rowVersion"] as number,
  );
  await mustCommand(state, "admin", "release-asset-to-service", { assetId, workOrderId, note: "Essai fait, rien à signaler" });
  log(`arranged: "${PROBLEM}" reported, repaired and back on the road on VH001`);
}

export default flow;
