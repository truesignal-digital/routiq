import { randomUUID } from "node:crypto";
import type { PurchaseLastPriceListResponse } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches, purchaseOrderRevisions } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/** What each item cost on the latest approved order to a supplier: the price a new order starts from. */
describe("last purchase prices", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let admin: Actor;
  let yaoundeAdmin: Actor;
  let technician: Actor;
  let tyre: string;
  let pads: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning({ id: branches.id });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    tyre = await newItem("Pneu 315/80 R22.5");
    pads = await newItem("Plaquettes de frein");
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newItem(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(admin.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  async function newSupplier(): Promise<string> {
    const supplierId = randomUUID();
    await api.ok(admin.token, "register-supplier", { supplierId, displayName: `Garage ${supplierId}`, kind: "PARTS_SELLER" });
    return supplierId;
  }

  type Lines = readonly (readonly [itemId: string, unitPriceMinor: number])[];

  async function waiting(supplierId: string, lines: Lines, branchCode = "DLA") {
    const payload = {
      orderId: randomUUID(),
      revisionId: randomUUID(),
      branchCode,
      supplierId,
      lines: lines.map(([itemId, unitPriceMinor]) => ({ lineKey: randomUUID(), itemId, quantity: 2, unitPriceMinor })),
    };
    await api.ok(technician.token, "submit-purchase-order", payload);
    return payload;
  }

  async function approve(order: { orderId: string; revisionId: string }, expectedVersion = 1) {
    const { orderId, revisionId } = order;
    await api.ok(director.token, "approve-purchase-order", { orderId, revisionId }, { expectedVersion });
  }

  async function approved(supplierId: string, lines: Lines, branchCode?: string) {
    const order = await waiting(supplierId, lines, branchCode);
    await approve(order);
    return order;
  }

  async function lastPrices(actor: Actor, supplierId: string, query = ""): Promise<PurchaseLastPriceListResponse> {
    const reply = await api.get(actor.token, `/v1/purchase-orders/last-prices?supplierId=${supplierId}${query}`);
    expect(reply.status).toBe(200);
    return reply.body as PurchaseLastPriceListResponse;
  }

  async function priceOf(actor: Actor, supplierId: string, itemId: string): Promise<number | undefined> {
    return (await lastPrices(actor, supplierId)).items.find((item) => item.itemId === itemId)?.unitPriceMinor;
  }

  it("answers each item's price on the latest approved order, dated when it was sent", async () => {
    const supplierId = await newSupplier();
    await approved(supplierId, [[tyre, 150_000], [pads, 60_000]]);
    const latest = await approved(supplierId, [[tyre, 125_000]]);
    const [revision] = await ctx.db
      .select({ sentAt: purchaseOrderRevisions.createdAt })
      .from(purchaseOrderRevisions)
      .where(eq(purchaseOrderRevisions.id, latest.revisionId));
    const { items, nextCursor } = await lastPrices(technician, supplierId);
    expect(items).toHaveLength(2);
    expect(items).toContainEqual({ itemId: tyre, unitPriceMinor: 125_000, submittedAt: revision!.sentAt.toISOString() });
    expect(items).toContainEqual(expect.objectContaining({ itemId: pads, unitPriceMinor: 60_000 }));
    expect(nextCursor).toBeNull();
  });

  it("goes by when an order was sent, not by when it was approved", async () => {
    const supplierId = await newSupplier();
    const first = await waiting(supplierId, [[tyre, 150_000]]);
    await approved(supplierId, [[tyre, 125_000]]);
    await approve(first);
    expect(await priceOf(technician, supplierId, tyre)).toBe(125_000);
  });

  it("ignores waiting, rejected and cancelled orders", async () => {
    const supplierId = await newSupplier();
    const cancelledLater = await approved(supplierId, [[tyre, 90_000], [pads, 50_000]]);
    await approved(supplierId, [[tyre, 125_000]]);
    await waiting(supplierId, [[tyre, 1]]);
    const rejected = await waiting(supplierId, [[tyre, 2]]);
    const { orderId, revisionId } = rejected;
    await api.ok(admin.token, "reject-purchase-order", { orderId, revisionId, reason: "Trop cher" }, { expectedVersion: 1 });
    const cancelled = await approved(supplierId, [[tyre, 3]]);
    for (const order of [cancelled, cancelledLater]) {
      await api.ok(admin.token, "cancel-purchase-order", { orderId: order.orderId, reason: "Fermé" }, { expectedVersion: 2 });
    }
    expect((await lastPrices(technician, supplierId)).items).toMatchObject([{ itemId: tyre, unitPriceMinor: 125_000 }]);
  });

  it("uses the version of a corrected order that was approved, under the supplier it names", async () => {
    const before = await newSupplier();
    const after = await newSupplier();
    const order = await waiting(before, [[tyre, 150_000]]);
    const { orderId, revisionId } = order;
    await api.ok(admin.token, "reject-purchase-order", { orderId, revisionId, reason: "Trop cher" }, { expectedVersion: 1 });
    const corrected = {
      ...order,
      revisionId: randomUUID(),
      supplierId: after,
      lines: [{ ...order.lines[0]!, unitPriceMinor: 140_000 }],
    };
    await api.ok(technician.token, "submit-purchase-order", corrected, { expectedVersion: 2 });
    expect(await priceOf(technician, after, tyre)).toBeUndefined();
    await approve(corrected, 3);
    expect(await priceOf(technician, after, tyre)).toBe(140_000);
    expect((await lastPrices(technician, before)).items).toEqual([]);
  });

  it("takes the first line when one order holds the item twice, and keeps a free price", async () => {
    const supplierId = await newSupplier();
    await approved(supplierId, [[tyre, 130_000], [pads, 0], [tyre, 120_000]]);
    expect(await priceOf(technician, supplierId, tyre)).toBe(130_000);
    expect(await priceOf(technician, supplierId, pads)).toBe(0);
  });

  it("answers nothing for another supplier, another company or a branch out of reach", async () => {
    const supplierId = await newSupplier();
    await approved(supplierId, [[tyre, 100_000]], "YDE");
    await approved(supplierId, [[tyre, 125_000]]);
    expect((await lastPrices(technician, await newSupplier())).items).toEqual([]);
    expect(await priceOf(admin, supplierId, tyre)).toBe(125_000);
    expect(await priceOf(yaoundeAdmin, supplierId, tyre)).toBe(100_000);

    const other = await seedWorkspace(ctx.db);
    await setModule(ctx.db, other.workspace.id, "INVENTORY", true);
    await setModule(ctx.db, other.workspace.id, "PURCHASING", true);
    const stranger = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DIRECTOR" });
    expect((await lastPrices(stranger, supplierId)).items).toEqual([]);
  });

  it("pages by item without losing one", async () => {
    const supplierId = await newSupplier();
    await approved(supplierId, [[tyre, 125_000], [pads, 60_000]]);
    await approved(supplierId, [[tyre, 130_000]]);
    const first = await lastPrices(technician, supplierId, "&limit=1");
    expect(first.items).toHaveLength(1);
    const second = await lastPrices(technician, supplierId, `&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(second.nextCursor).toBeNull();
    expect(new Map([...first.items, ...second.items].map((item) => [item.itemId, item.unitPriceMinor]))).toEqual(
      new Map([[tyre, 130_000], [pads, 60_000]]),
    );
  });

  it("is refused to other roles, with the module off, and without a supplier", async () => {
    const path = `/v1/purchase-orders/last-prices?supplierId=${randomUUID()}`;
    for (const role of ["FINANCE", "CASHIER", "DRIVER"] as const) {
      const actor = await seedActor(ctx.db, { workspaceId, role });
      expect(await api.get(actor.token, path)).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
    }
    for (const query of ["", "?supplierId=nope", `?supplierId=${randomUUID()}&cursor=nope`]) {
      expect((await api.get(technician.token, `/v1/purchase-orders/last-prices${query}`)).status).toBe(400);
    }
    await setModule(ctx.db, workspaceId, "PURCHASING", false);
    try {
      expect(await api.get(technician.token, path)).toMatchObject({ status: 403, body: { error: { code: "MODULE_DISABLED" } } });
    } finally {
      await setModule(ctx.db, workspaceId, "PURCHASING", true);
    }
  });
});
