import { randomUUID } from "node:crypto";
import { ROLES, type PurchaseOrderDetail, type PurchaseOrderListResponse } from "@routiq/contracts";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  approvalRules,
  auditEvents,
  branches,
  financialEntries,
  financialPostings,
  inventoryItems,
  parties,
  purchaseOrderLines,
  purchaseOrders,
  stockMovements,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { loadApprovalRules, matchApproval } from "./approvals.js";

/**
 * Purchase orders, slice 1 (docs/specs/stock-management.md, ADR-0017): anybody
 * in the workshop asks, a second person decides whatever the amount, a Director
 * may approve their own under a name that says so, and nothing moves stock or
 * money.
 */
describe("purchase orders", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let secondDirector: Actor;
  let admin: Actor;
  let yaoundeAdmin: Actor;
  let technician: Actor;
  let secondTechnician: Actor;
  let supplierId: string;
  let tyre: string;
  let pads: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR", displayName: "Direction Akwa" });
    secondDirector = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", displayName: "Admin Akwa" });
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning({ id: branches.id });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", displayName: "Tech Bonaberi" });
    secondTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    supplierId = await newSupplier("Garage Akwa");
    tyre = await newPart("Pneu 315/80 R22.5");
    pads = await newPart("Plaquettes de frein");
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newPart(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(admin.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  async function newSupplier(displayName: string): Promise<string> {
    const id = randomUUID();
    await api.ok(admin.token, "register-supplier", { supplierId: id, displayName, kind: "PARTS_SELLER" });
    return id;
  }

  function line(itemId: string, quantity: number, unitPriceMinor: number) {
    return { lineKey: randomUUID(), itemId, quantity, unitPriceMinor };
  }

  function order(extra: Record<string, unknown> = {}) {
    return {
      orderId: randomUUID(),
      revisionId: randomUUID(),
      branchCode: "DLA",
      supplierId,
      lines: [line(tyre, 8, 150_000), line(pads, 2, 60_000)],
      ...extra,
    };
  }

  function ids(payload: { orderId: string; revisionId: string }) {
    return { orderId: payload.orderId, revisionId: payload.revisionId };
  }

  async function submitted(actor: Actor, extra: Record<string, unknown> = {}) {
    const payload = order(extra);
    expect(await api.ok(actor.token, "submit-purchase-order", payload)).toMatchObject({
      recordStatus: "SUBMITTED",
      rowVersion: 1,
    });
    return payload;
  }

  async function detail(actor: Actor, orderId: string): Promise<PurchaseOrderDetail> {
    const reply = await api.get(actor.token, `/v1/purchase-orders/${orderId}`);
    expect(reply.status).toBe(200);
    return reply.body as PurchaseOrderDetail;
  }

  async function list(actor: Actor, query = ""): Promise<PurchaseOrderListResponse> {
    const reply = await api.get(actor.token, `/v1/purchase-orders${query}`);
    expect(reply.status).toBe(200);
    return reply.body as PurchaseOrderListResponse;
  }

  async function booksAndStock() {
    const rows = await Promise.all(
      [stockMovements, financialEntries, financialPostings].map((table) =>
        ctx.db.select({ n: count() }).from(table).where(eq(table.workspaceId, workspaceId)),
      ),
    );
    return rows.map(([row]) => row?.n);
  }

  it("waits for a second person, who approves it, and moves no stock and no money", async () => {
    const before = await booksAndStock();
    const payload = await submitted(technician);
    expect(await detail(technician, payload.orderId)).toMatchObject({
      status: "WAITING_APPROVAL",
      supplier: { id: supplierId, name: "Garage Akwa" },
      branch: { code: "DLA" },
      requester: { principalId: technician.principalId },
      totalMinor: 1_320_000,
      lineCount: 2,
      lines: [
        { lineNo: 1, item: { id: tyre, name: "Pneu 315/80 R22.5" }, quantity: 8, unitPriceMinor: 150_000, totalMinor: 1_200_000 },
        { lineNo: 2, item: { id: pads }, quantity: 2, unitPriceMinor: 60_000, totalMinor: 120_000 },
      ],
    });

    expect(
      await api.ok(admin.token, "approve-purchase-order", { ...ids(payload), note: "Accord" }, { expectedVersion: 1 }),
    ).toMatchObject({ recordStatus: "APPROVED", rowVersion: 2 });
    const approved = await detail(technician, payload.orderId);
    expect(approved.status).toBe("APPROVED");
    expect(approved.revisions).toMatchObject([
      {
        revisionNo: 1,
        state: "APPROVED",
        submittedBy: { principalId: technician.principalId },
        decidedBy: { principalId: admin.principalId },
        decisionKind: "REVIEWED",
        decisionNote: "Accord",
      },
    ]);
    expect(await booksAndStock()).toEqual(before);
  });

  it("holds every order for review, whatever the role and the amount", async () => {
    const rules = await loadApprovalRules(ctx.db as never, workspaceId, "submit-purchase-order");
    expect(rules).toHaveLength(3);
    for (const role of ROLES) {
      for (const amountMinor of [undefined, 0, 1, 1_000_000_000]) {
        expect(matchApproval(rules, role, amountMinor === undefined ? {} : { amountMinor }).outcome).toBe("APPROVAL_REQUIRED");
      }
    }
    const free = await submitted(director, { lines: [line(tyre, 1, 0)] });
    expect((await detail(director, free.orderId)).status).toBe("WAITING_APPROVAL");
  });

  it("stays waiting even when a company gave somebody an unlimited band", async () => {
    const [rule] = await ctx.db
      .insert(approvalRules)
      .values({ workspaceId, commandType: "submit-purchase-order", requiredRole: "ADMIN" })
      .returning({ id: approvalRules.id });
    try {
      const payload = await submitted(admin);
      expect((await detail(admin, payload.orderId)).status).toBe("WAITING_APPROVAL");
    } finally {
      await ctx.db.delete(approvalRules).where(eq(approvalRules.id, rule!.id));
    }
  });

  it("refuses whoever submitted it, whatever their role", async () => {
    for (const maker of [director, admin]) {
      const payload = await submitted(maker);
      expect(
        await api.send(maker.token, "approve-purchase-order", ids(payload), { expectedVersion: 1 }),
      ).toMatchObject({ status: 403, body: { error: { code: "MAKER_CANNOT_APPROVE" } } });
    }
  });

  it("lets a Director approve their own order, and the history says nobody reviewed it", async () => {
    const own = await submitted(director);
    expect(
      await api.send(secondDirector.token, "self-approve-purchase-order", ids(own), { expectedVersion: 1 }),
    ).toMatchObject({ status: 403, body: { error: { code: "PURCHASE_ORDER_NOT_SUBMITTER" } } });
    await api.ok(director.token, "self-approve-purchase-order", ids(own), { expectedVersion: 1 });
    expect((await detail(director, own.orderId)).revisions[0]).toMatchObject({
      state: "APPROVED",
      decisionKind: "SELF_APPROVED",
      decidedBy: { principalId: director.principalId, displayName: "Direction Akwa" },
    });

    const adminOwn = await submitted(admin);
    expect(
      await api.send(admin.token, "self-approve-purchase-order", ids(adminOwn), { expectedVersion: 1 }),
    ).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
  });

  it("is rejected with a reason and submitted again under the same number and requester", async () => {
    const payload = await submitted(technician);
    const { orderNumber } = await detail(technician, payload.orderId);
    await api.ok(admin.token, "reject-purchase-order", { ...ids(payload), reason: "Prix trop élevé" }, { expectedVersion: 1 });
    expect(await detail(technician, payload.orderId)).toMatchObject({
      status: "REJECTED",
      revisions: [{ rejectedReason: "Prix trop élevé" }],
    });

    const otherSupplier = await newSupplier("Pneus du Wouri");
    const corrected = {
      ...payload,
      revisionId: randomUUID(),
      supplierId: otherSupplier,
      lines: [{ ...payload.lines[0]!, unitPriceMinor: 140_000 }],
    };
    expect(await api.send(secondTechnician.token, "submit-purchase-order", corrected)).toMatchObject({
      status: 400,
      body: { error: { code: "EXPECTED_VERSION_REQUIRED" } },
    });
    expect(
      await api.send(secondTechnician.token, "submit-purchase-order", { ...corrected, branchCode: "YDE" }, { expectedVersion: 2 }),
    ).toMatchObject({ status: 422, body: { error: { code: "PURCHASE_ORDER_BRANCH_FIXED", metadata: { branchCode: "DLA" } } } });
    await api.ok(secondTechnician.token, "submit-purchase-order", corrected, { expectedVersion: 2 });

    const again = await detail(technician, payload.orderId);
    expect(again).toMatchObject({
      status: "WAITING_APPROVAL",
      orderNumber,
      revisionNo: 2,
      rowVersion: 3,
      requester: { principalId: technician.principalId },
      submittedBy: { principalId: secondTechnician.principalId },
      supplier: { name: "Pneus du Wouri" },
      totalMinor: 1_120_000,
      lineCount: 1,
    });
    expect(again.revisions.map((revision) => [revision.revisionNo, revision.state])).toEqual([
      [2, "SUBMITTED"],
      [1, "REJECTED"],
    ]);
    // The first version is a decided one: it cannot be decided again.
    expect(
      await api.send(admin.token, "approve-purchase-order", ids(payload), { expectedVersion: 3 }),
    ).toMatchObject({ status: 422, body: { error: { code: "REFERENCE_NOT_FOUND" } } });
    await api.ok(admin.token, "approve-purchase-order", ids(corrected), { expectedVersion: 3 });
  });

  it("is not submitted again while it waits or once it is approved", async () => {
    const payload = await submitted(technician);
    const next = { ...payload, revisionId: randomUUID() };
    expect(await api.send(technician.token, "submit-purchase-order", next, { expectedVersion: 1 })).toMatchObject({
      status: 409,
      body: { error: { code: "INVALID_STATE_TRANSITION", metadata: { from: "SUBMITTED" } } },
    });
    await api.ok(admin.token, "approve-purchase-order", ids(payload), { expectedVersion: 1 });
    expect(await api.send(technician.token, "submit-purchase-order", next, { expectedVersion: 2 })).toMatchObject({
      status: 409,
      body: { error: { code: "INVALID_STATE_TRANSITION", metadata: { from: "APPROVED" } } },
    });
    expect(
      await api.send(admin.token, "reject-purchase-order", { ...ids(payload), reason: "Trop tard" }, { expectedVersion: 2 }),
    ).toMatchObject({ status: 409, body: { error: { code: "INVALID_STATE_TRANSITION" } } });
  });

  it("refuses a decision made on an old page", async () => {
    const payload = await submitted(technician);
    await api.ok(admin.token, "reject-purchase-order", { ...ids(payload), reason: "Doublon" }, { expectedVersion: 1 });
    expect(
      await api.send(director.token, "approve-purchase-order", ids(payload), { expectedVersion: 1 }),
    ).toMatchObject({ status: 409, body: { error: { code: "VERSION_CONFLICT" } } });
  });

  it("is cancelled with a reason by whoever asked, an Administrateur or a Director, not another Technicien", async () => {
    const payload = await submitted(technician);
    expect(
      await api.send(secondTechnician.token, "cancel-purchase-order", { orderId: payload.orderId, reason: "Non" }, { expectedVersion: 1 }),
    ).toMatchObject({ status: 403, body: { error: { code: "PURCHASE_ORDER_NOT_REQUESTER" } } });
    await api.ok(technician.token, "cancel-purchase-order", { orderId: payload.orderId, reason: "Pneus trouvés en stock" }, { expectedVersion: 1 });
    expect(await detail(admin, payload.orderId)).toMatchObject({
      status: "CANCELLED",
      cancellation: { by: { principalId: technician.principalId }, reason: "Pneus trouvés en stock" },
      revisions: [{ state: "WITHDRAWN" }],
    });
    expect(
      await api.send(admin.token, "approve-purchase-order", ids(payload), { expectedVersion: 2 }),
    ).toMatchObject({ status: 409, body: { error: { code: "INVALID_STATE_TRANSITION", metadata: { from: "CANCELLED" } } } });

    const approved = await submitted(technician);
    await api.ok(admin.token, "approve-purchase-order", ids(approved), { expectedVersion: 1 });
    await api.ok(admin.token, "cancel-purchase-order", { orderId: approved.orderId, reason: "Fournisseur fermé" }, { expectedVersion: 2 });
    expect((await detail(admin, approved.orderId)).status).toBe("CANCELLED");
  });

  it("belongs to the branch it is delivered to", async () => {
    const payload = await submitted(technician);
    expect((await api.get(yaoundeAdmin.token, `/v1/purchase-orders/${payload.orderId}`)).status).toBe(404);
    expect((await list(yaoundeAdmin)).items.some((item) => item.id === payload.orderId)).toBe(false);
    expect(
      await api.send(yaoundeAdmin.token, "approve-purchase-order", ids(payload), { expectedVersion: 1 }),
    ).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
    expect(await api.send(yaoundeAdmin.token, "submit-purchase-order", order())).toMatchObject({
      status: 403,
      body: { error: { code: "ROLE_FORBIDDEN" } },
    });
  });

  it("draws no number for a refused order", async () => {
    const first = await submitted(technician);
    const inactive = await newPart("Filtre abandonné");
    await ctx.db.update(inventoryItems).set({ active: false }).where(eq(inventoryItems.id, inactive));
    const closed = await newSupplier("Garage fermé");
    await ctx.db.update(parties).set({ active: false }).where(eq(parties.id, closed));
    for (const [extra, referenceType] of [
      [{ lines: [line(inactive, 1, 1_000)] }, "inventory_item"],
      [{ lines: [line(randomUUID(), 1, 1_000)] }, "inventory_item"],
      [{ supplierId: closed }, "supplier"],
    ] as const) {
      expect(await api.send(technician.token, "submit-purchase-order", order(extra))).toMatchObject({
        status: 422,
        body: { error: { code: "REFERENCE_NOT_FOUND", metadata: { referenceType } } },
      });
    }
    const second = await submitted(technician);
    expect((await detail(technician, second.orderId)).orderNumber).toBe((await detail(technician, first.orderId)).orderNumber + 1);
  });

  it("refuses an order with no line, too many, a repeated line or a total no number holds", async () => {
    const repeated = line(tyre, 1, 1_000);
    for (const lines of [
      [],
      Array.from({ length: 51 }, () => line(tyre, 1, 1_000)),
      [repeated, { ...repeated }],
      [line(tyre, 0, 1_000)],
      [line(tyre, 1_000_000, Number.MAX_SAFE_INTEGER)],
    ]) {
      expect(await api.send(technician.token, "submit-purchase-order", order({ lines }))).toMatchObject({
        status: 400,
        body: { error: { code: "VALIDATION_FAILED" } },
      });
    }
  });

  it("answers a retry with the first result", async () => {
    const payload = order();
    const envelope = { commandId: randomUUID(), idempotencyKey: randomUUID() };
    const first = await api.ok(technician.token, "submit-purchase-order", payload, envelope);
    const retry = await api.ok(technician.token, "submit-purchase-order", payload, envelope);
    expect(retry).toMatchObject({ recordId: first.recordId, idempotentReplay: true });
    const rows = await ctx.db.select().from(purchaseOrders).where(eq(purchaseOrders.id, payload.orderId));
    expect(rows).toHaveLength(1);
    const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, payload.orderId));
    expect(events.map((event) => event.eventType)).toEqual(["purchase_order.submitted"]);
    expect(await ctx.db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.revisionId, payload.revisionId))).toHaveLength(2);
  });

  it("lists newest first, by status, number and supplier, page by page", async () => {
    const wanted = await newSupplier("Zone Bassa Pièces");
    const older = await submitted(technician, { supplierId: wanted });
    const newer = await submitted(technician, { supplierId: wanted });
    await api.ok(admin.token, "approve-purchase-order", ids(older), { expectedVersion: 1 });

    const found = await list(technician, "?search=bassa");
    expect(found.items.map((item) => item.id)).toEqual([newer.orderId, older.orderId]);
    expect((await list(technician, "?search=bassa&status=APPROVED")).items.map((item) => item.id)).toEqual([older.orderId]);
    expect((await list(technician, "?search=bassa&status=CANCELLED")).items).toEqual([]);

    const { orderNumber } = found.items[0]!;
    for (const search of [`${orderNumber}`, `BC-${String(orderNumber).padStart(4, "0")}`, `po-${orderNumber}`]) {
      expect((await list(technician, `?search=${search}`)).items.map((item) => item.id)).toEqual([newer.orderId]);
    }

    const first = await list(technician, "?search=bassa&limit=1");
    expect(first.items).toHaveLength(1);
    const next = await list(technician, `?search=bassa&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect(next.items.map((item) => item.id)).toEqual([older.orderId]);
    expect(next.nextCursor).toBeNull();
  });

  it("does nothing while the module is off", async () => {
    await setModule(ctx.db, workspaceId, "PURCHASING", false);
    try {
      expect(await api.send(technician.token, "submit-purchase-order", order())).toMatchObject({
        status: 403,
        body: { error: { code: "MODULE_DISABLED" } },
      });
      expect((await api.get(technician.token, "/v1/purchase-orders")).status).toBe(403);
    } finally {
      await setModule(ctx.db, workspaceId, "PURCHASING", true);
    }
  });
});
