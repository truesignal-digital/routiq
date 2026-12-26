import { randomUUID } from "node:crypto";
import type { PurchaseExpectedItem, PurchaseExpectedListResponse } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const today = new Date().toISOString().slice(0, 10);

/** What is already on its way for an item: the reason not to order it a second time. */
describe("items still expected on purchase orders", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let doualaId: string;
  let yaoundeId: string;
  let supplierId: string;
  let director: Actor;
  let admin: Actor;
  let doualaAdmin: Actor;
  let yaoundeAdmin: Actor;
  let technician: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    doualaId = seeded.branch.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning({ id: branches.id });
    yaoundeId = yaounde!.id;
    doualaAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [doualaId] });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaoundeId] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    supplierId = randomUUID();
    await api.ok(admin.token, "register-supplier", { supplierId, displayName: "Garage Akwa", kind: "PARTS_SELLER" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newItem(): Promise<string> {
    const id = randomUUID();
    await api.ok(admin.token, "create-inventory-item", { id, name: `Pneu ${id}`, unit: "PIECE" });
    return id;
  }

  async function waiting(lines: readonly (readonly [itemId: string, quantity: number])[], branchCode = "DLA") {
    const payload = {
      orderId: randomUUID(),
      revisionId: randomUUID(),
      branchCode,
      supplierId,
      lines: lines.map(([itemId, quantity]) => ({ lineKey: randomUUID(), itemId, quantity, unitPriceMinor: 1_000 })),
    };
    await api.ok(technician.token, "submit-purchase-order", payload);
    return payload;
  }

  type Order = Awaited<ReturnType<typeof waiting>>;

  async function approve({ orderId, revisionId }: Order, expectedVersion = 1) {
    await api.ok(director.token, "approve-purchase-order", { orderId, revisionId }, { expectedVersion });
  }

  async function approved(...args: Parameters<typeof waiting>) {
    const order = await waiting(...args);
    await approve(order);
    return order;
  }

  async function reject({ orderId, revisionId }: Order) {
    await api.ok(admin.token, "reject-purchase-order", { orderId, revisionId, reason: "Trop cher" }, { expectedVersion: 1 });
  }

  /** `quantity` of the order's first line goes into the store; the rest of the delivery is turned away. */
  async function receive(order: Order, quantity: number, refused = 0) {
    const { lineKey } = order.lines[0]!;
    await api.ok(technician.token, "receive-purchase-order", {
      orderId: order.orderId,
      receiptId: randomUUID(),
      entryId: randomUUID(),
      economicDate: today,
      lines: [{ lineKey, movementId: randomUUID(), quantity }],
      refusals: refused === 0 ? [] : [{ lineKey, quantity: refused, reason: "DAMAGED" }],
    });
  }

  async function list(actor: Actor, query = ""): Promise<PurchaseExpectedListResponse> {
    const reply = await api.get(actor.token, `/v1/purchase-orders/expected${query}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return reply.body as PurchaseExpectedListResponse;
  }

  async function expected(actor: Actor, itemId: string, query = ""): Promise<PurchaseExpectedItem | undefined> {
    return (await list(actor, query)).items.find((item) => item.itemId === itemId);
  }

  it("counts an order from the moment it waits, names it, and only the units still to come", async () => {
    const item = await newItem();
    expect(await expected(technician, item)).toBeUndefined();
    const order = await waiting([[item, 6]]);
    expect(await expected(technician, item)).toEqual({
      itemId: item,
      expectedQuantity: 6,
      toApproveQuantity: 6,
      orderCount: 1,
      order: { id: order.orderId, orderNumber: expect.any(Number) },
    });
    await approve(order);
    expect(await expected(technician, item)).toMatchObject({ expectedQuantity: 6, toApproveQuantity: 0 });
    await receive(order, 2, 1);
    // The damaged one did not go into the store: it is still to come.
    expect((await expected(technician, item))?.expectedQuantity).toBe(4);
    await receive(order, 4);
    expect(await expected(technician, item)).toBeUndefined();
  });

  it("does not let one line's delivery hide another line of the same order", async () => {
    const [tyre, pads] = [await newItem(), await newItem()];
    const order = await approved([[tyre, 4], [pads, 3]]);
    await receive(order, 4);
    expect(await expected(technician, tyre)).toBeUndefined();
    expect((await expected(technician, pads))?.expectedQuantity).toBe(3);
  });

  it("adds the item's two lines of one order and still names the order", async () => {
    const item = await newItem();
    const { orderId } = await approved([[item, 4], [item, 3]]);
    expect(await expected(technician, item)).toMatchObject({ expectedQuantity: 7, orderCount: 1, order: { id: orderId } });
  });

  it("adds two orders, names neither, and says how much still waits for approval", async () => {
    const item = await newItem();
    await approved([[item, 4]]);
    await waiting([[item, 5]]);
    expect(await expected(technician, item)).toEqual({
      itemId: item,
      expectedQuantity: 9,
      toApproveQuantity: 5,
      orderCount: 2,
      order: null,
    });
  });

  it("ignores rejected and cancelled orders, and counts a corrected one once, as it now stands", async () => {
    const item = await newItem();
    const cancelled = await approved([[item, 10]]);
    await api.ok(admin.token, "cancel-purchase-order", { orderId: cancelled.orderId, reason: "Fermé" }, { expectedVersion: 2 });
    const order = await waiting([[item, 8]]);
    await reject(order);
    expect(await expected(technician, item)).toBeUndefined();
    const corrected = { ...order, revisionId: randomUUID(), lines: [{ ...order.lines[0]!, quantity: 5 }] };
    await api.ok(technician.token, "submit-purchase-order", corrected, { expectedVersion: 2 });
    expect(await expected(technician, item)).toMatchObject({ expectedQuantity: 5, orderCount: 1 });
  });

  it("answers for the caller's branches only, and for one of them on request", async () => {
    const item = await newItem();
    await approved([[item, 4]]);
    const there = await approved([[item, 3]], "YDE");
    expect(await expected(director, item)).toMatchObject({ expectedQuantity: 7, order: null });
    const narrowed = { expectedQuantity: 3, order: { id: there.orderId } };
    expect(await expected(yaoundeAdmin, item)).toMatchObject(narrowed);
    expect(await expected(director, item, `?branchId=${yaoundeId}`)).toMatchObject(narrowed);
    expect((await expected(doualaAdmin, item))?.expectedQuantity).toBe(4);
    expect(await expected(doualaAdmin, item, `?branchId=${yaoundeId}`)).toBeUndefined();
  });

  it("answers nothing to another company", async () => {
    const item = await newItem();
    await approved([[item, 4]]);
    const other = await seedWorkspace(ctx.db);
    await setModule(ctx.db, other.workspace.id, "INVENTORY", true);
    await setModule(ctx.db, other.workspace.id, "PURCHASING", true);
    const stranger = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DIRECTOR" });
    expect((await list(stranger)).items).toEqual([]);
    expect(await expected(stranger, item)).toBeUndefined();
  });

  it("pages by item without losing one", async () => {
    const items = [await newItem(), await newItem(), await newItem()];
    await approved(items.map((item) => [item, 1] as const));
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page = await list(director, `?limit=2${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...page.items.map(({ itemId }) => itemId));
      cursor = page.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(expect.arrayContaining(items));
  });

  it("is refused to other roles, with the module off, and for a malformed question", async () => {
    const path = "/v1/purchase-orders/expected";
    for (const role of ["FINANCE", "CASHIER", "DRIVER"] as const) {
      const actor = await seedActor(ctx.db, { workspaceId, role });
      expect(await api.get(actor.token, path)).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
    }
    for (const query of ["?branchId=nope", "?cursor=nope"]) {
      expect((await api.get(technician.token, `${path}${query}`)).status).toBe(400);
    }
    await setModule(ctx.db, workspaceId, "PURCHASING", false);
    try {
      expect(await api.get(technician.token, path)).toMatchObject({ status: 403, body: { error: { code: "MODULE_DISABLED" } } });
    } finally {
      await setModule(ctx.db, workspaceId, "PURCHASING", true);
    }
  });
});
