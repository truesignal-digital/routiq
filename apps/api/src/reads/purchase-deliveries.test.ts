import { randomUUID } from "node:crypto";
import { purchaseDeliveryListResponse } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const today = new Date().toISOString().slice(0, 10);
const PATH = "/v1/purchase-orders/deliveries";

/** Every delivery in one list, so one can be found and printed without opening its order first (#942). */
describe("deliveries of purchase orders", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let yaoundeId: string;
  let supplierId: string;
  let itemId: string;
  let director: Actor;
  let technician: Actor;
  let yaoundeAdmin: Actor;
  let first: string;
  let second: string;
  let there: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning({ id: branches.id });
    yaoundeId = yaounde!.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaoundeId] });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    supplierId = randomUUID();
    await api.ok(director.token, "register-supplier", { supplierId, displayName: "Garage Akwa", kind: "PARTS_SELLER" });
    itemId = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: itemId, name: "Pneu", unit: "PIECE" });
    const order = await approved("DLA");
    first = await receive(order, 1, "BL-881");
    second = await receive(order, 2);
    there = await receive(await approved("YDE"), 1);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function approved(branchCode: string) {
    const [orderId, revisionId, lineKey] = [randomUUID(), randomUUID(), randomUUID()];
    await api.ok(technician.token, "submit-purchase-order", {
      orderId,
      revisionId,
      branchCode,
      supplierId,
      lines: [{ lineKey, itemId, quantity: 5, unitPriceMinor: 1_000 }],
    });
    await api.ok(director.token, "approve-purchase-order", { orderId, revisionId }, { expectedVersion: 1 });
    return { orderId, lineKey };
  }

  async function receive({ orderId, lineKey }: { orderId: string; lineKey: string }, quantity: number, deliveryNoteNumber?: string) {
    const receiptId = randomUUID();
    await api.ok(technician.token, "receive-purchase-order", {
      orderId,
      receiptId,
      entryId: randomUUID(),
      economicDate: today,
      ...(deliveryNoteNumber === undefined ? {} : { deliveryNoteNumber }),
      lines: [{ lineKey, movementId: randomUUID(), quantity }],
      refusals: [],
    });
    return receiptId;
  }

  async function list(actor: Actor, query = "") {
    const reply = await api.get(actor.token, `${PATH}${query}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return purchaseDeliveryListResponse.parse(reply.body);
  }
  const ids = async (actor: Actor, query = "") => (await list(actor, query)).items.map(({ id }) => id);

  it("lists them newest first, each with its order, supplier, branch and who received it", async () => {
    const { items } = await list(technician);
    expect(items.map(({ id }) => id)).toEqual([there, second, first]);
    expect(items[2]).toMatchObject({
      supplierName: "Garage Akwa",
      branch: { code: "DLA" },
      economicDate: today,
      receivedBy: { principalId: technician.principalId },
      deliveryNoteNumber: "BL-881",
    });
    expect(items[1]!.order).toEqual(items[2]!.order);
  });

  it("finds one by its order's number, its supplier or its delivery note", async () => {
    const { orderNumber } = (await list(director)).items[2]!.order;
    expect(await ids(director, `?search=PO-${String(orderNumber).padStart(4, "0")}`)).toEqual([second, first]);
    expect(await ids(director, "?search=akwa")).toHaveLength(3);
    expect(await ids(director, "?search=bl-88")).toEqual([first]);
    expect(await ids(director, "?search=nobody")).toEqual([]);
  });

  it("answers for the caller's branches only, and nothing to another company", async () => {
    expect(await ids(yaoundeAdmin)).toEqual([there]);
    expect(await ids(director, `?branchId=${yaoundeId}`)).toEqual([there]);
    const other = (await seedWorkspace(ctx.db)).workspace.id;
    await setModule(ctx.db, other, "INVENTORY", true);
    await setModule(ctx.db, other, "PURCHASING", true);
    expect(await ids(await seedActor(ctx.db, { workspaceId: other, role: "DIRECTOR" }))).toEqual([]);
  });

  it("pages without losing one", async () => {
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page = await list(director, `?limit=1${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([there, second, first]);
  });

  it("is refused to a role that does not read orders, with the module off, and for a malformed question", async () => {
    const driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    expect((await api.get(driver.token, PATH)).status).toBe(403);
    for (const query of ["?branchId=nope", "?cursor=nope"]) {
      expect((await api.get(director.token, `${PATH}${query}`)).status).toBe(400);
    }
    await setModule(ctx.db, workspaceId, "PURCHASING", false);
    try {
      expect(await api.get(director.token, PATH)).toMatchObject({ status: 403, body: { error: { code: "MODULE_DISABLED" } } });
    } finally {
      await setModule(ctx.db, workspaceId, "PURCHASING", true);
    }
  });
});
