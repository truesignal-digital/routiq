import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assets,
  categories,
  financialEntries,
  financialPostings,
  postingPeriods,
  stockBuckets,
  stockMovements,
  workOrders,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * Slice 4 of the Stock spec (#758): issue-stock takes parts out of the store
 * at its weighted average, to an APPROVED work order (its vehicle) or straight
 * to a vehicle, and moves their cost with one allocation entry; return-stock
 * brings part of an issue back, cumulative-proportionally, and reverses that
 * share. Over the balance warns and saves; a movement worth 0 writes no entry.
 */
describe("issue-stock and return-stock", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let technician: Actor;
  let assetId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    assetId = await seedAsset(ctx.app, director.token, { assetCode: "LT-101" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newPart(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  async function receive(itemId: string, quantity: number, unitPriceMinor: number): Promise<string> {
    const movementId = randomUUID();
    await api.ok(technician.token, "receive-stock", {
      movementId,
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity,
      unitPriceMinor,
      economicDate: today,
      supplierName: "Auto Pièces Akwa",
      paymentMethod: "CASH",
    });
    return movementId;
  }

  async function openWorkOrder(onAsset = assetId): Promise<string> {
    const workOrderId = randomUUID();
    const done = await api.ok(technician.token, "create-work-order", {
      workOrderId,
      assetId: onAsset,
      description: "Vidange",
      expectedCostMinor: 0,
    });
    expect(done.recordStatus).toBe("APPROVED");
    return workOrderId;
  }

  function issue(itemId: string, target: { workOrderId: string } | { assetId: string }, quantity = 2) {
    return { movementId: randomUUID(), entryId: randomUUID(), itemId, quantity, economicDate: today, ...target };
  }

  function giveBack(issueMovementId: string, quantity: number) {
    return { movementId: randomUUID(), entryId: randomUUID(), issueMovementId, quantity, economicDate: today };
  }

  async function bucket(itemId: string) {
    const [row] = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId));
    return row;
  }

  async function movement(id: string) {
    const [row] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, id));
    return row;
  }

  async function postingsOf(entryId: string) {
    return ctx.db
      .select({
        lineNo: financialPostings.lineNo,
        amountMinor: financialPostings.amountMinor,
        assetId: financialPostings.assetId,
        workOrderId: financialPostings.workOrderId,
        category: categories.code,
      })
      .from(financialPostings)
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(eq(financialPostings.financialEntryId, entryId))
      .orderBy(financialPostings.lineNo);
  }

  async function expectBucketIsSumOfMovements(itemId: string) {
    const rows = await ctx.db.select().from(stockMovements).where(eq(stockMovements.itemId, itemId));
    const held = await bucket(itemId);
    expect(held?.qtyOnHand).toBe(rows.reduce((sum, row) => sum + BigInt(row.quantity), 0n));
    expect(held?.totalValueMinor).toBe(rows.reduce((sum, row) => sum + row.valueMinor, 0n));
  }

  it("as Technicien on an open work order, issues 2 at the store's average: the balance drops 2, one allocation entry", async () => {
    const itemId = await newPart("Filtre à huile");
    await receive(itemId, 10, 5_000);
    await receive(itemId, 10, 6_000); // the average is 5 500
    const workOrderId = await openWorkOrder();

    const payload = issue(itemId, { workOrderId });
    const reply = await api.send(technician.token, "issue-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({
      recordId: payload.movementId,
      recordStatus: "ISSUED",
      warnings: [],
      children: [{ entityType: "financial_entry", id: payload.entryId, status: "POSTED" }],
    });

    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 18n, totalValueMinor: 99_000n });
    expect(await movement(payload.movementId)).toMatchObject({
      kind: "ISSUE",
      quantity: -2,
      valueMinor: -11_000n,
      flags: [],
      assetId,
      workOrderId,
      financialEntryId: payload.entryId,
    });

    const [entry] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, payload.entryId));
    expect(entry).toMatchObject({
      entryKind: "ALLOCATION",
      direction: "EXPENSE",
      amountMinor: 0n,
      paymentMethod: "OTHER",
      status: "POSTED",
      description: "Filtre à huile × 2",
      isLatePosting: false,
    });
    expect(entry?.entryNumber).toMatch(new RegExp(`^DLA-${today.slice(0, 4)}-\\d{5}$`));
    expect(entry?.postingPeriodId).not.toBeNull();
    // +cost on the vehicle and the order in PARTS, −cost on the branch in STOCK_PURCHASE.
    expect(await postingsOf(payload.entryId)).toEqual([
      { lineNo: 1, amountMinor: 11_000n, assetId, workOrderId, category: "PARTS" },
      { lineNo: 2, amountMinor: -11_000n, assetId: null, workOrderId: null, category: "STOCK_PURCHASE" },
    ]);
    const [parts] = await ctx.db.select().from(categories).where(eq(categories.id, entry!.categoryId));
    expect(parts?.code).toBe("PARTS");
    await expectBucketIsSumOfMovements(itemId);
  });

  it("issues a part straight to a vehicle, without a work order", async () => {
    const itemId = await newPart("Ampoule H4");
    await receive(itemId, 4, 2_500);
    const payload = issue(itemId, { assetId }, 1);
    await api.ok(technician.token, "issue-stock", payload);
    expect(await movement(payload.movementId)).toMatchObject({ quantity: -1, valueMinor: -2_500n, assetId, workOrderId: null });
    expect(await postingsOf(payload.entryId)).toEqual([
      { lineNo: 1, amountMinor: 2_500n, assetId, workOrderId: null, category: "PARTS" },
      { lineNo: 2, amountMinor: -2_500n, assetId: null, workOrderId: null, category: "STOCK_PURCHASE" },
    ]);
  });

  it("issuing more than the balance warns and saves, and flags the movement", async () => {
    const itemId = await newPart("Plaquettes de frein");
    await receive(itemId, 2, 7_000);
    const payload = issue(itemId, { assetId }, 5);
    const reply = await api.send(technician.token, "issue-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({ warnings: ["STOCK_NEGATIVE_BALANCE"] });
    // 2 at the average (14 000) and the 3 short at the last cost (7 000 each).
    expect(await movement(payload.movementId)).toMatchObject({
      quantity: -5,
      valueMinor: -35_000n,
      flags: ["NEGATIVE_BALANCE"],
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: -3n, totalValueMinor: -21_000n });
    await expectBucketIsSumOfMovements(itemId);
  });

  it("writes no entry for a movement worth 0: a part never priced", async () => {
    const itemId = await newPart("Joint de culasse");
    const payload = issue(itemId, { assetId }, 1);
    const reply = await api.send(technician.token, "issue-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({ children: [], warnings: ["STOCK_NEGATIVE_BALANCE"] });
    expect(await movement(payload.movementId)).toMatchObject({
      quantity: -1,
      valueMinor: 0n,
      financialEntryId: null,
      flags: ["NEGATIVE_BALANCE"],
    });
    const entries = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, payload.entryId));
    expect(entries).toEqual([]);
  });

  it("refuses every work-order state but APPROVED with WORK_ORDER_NOT_OPEN, and writes nothing", async () => {
    const itemId = await newPart("Courroie");
    await receive(itemId, 5, 3_000);
    for (const status of ["SUBMITTED", "COMPLETION_SUBMITTED", "COMPLETED", "REJECTED", "CANCELLED"] as const) {
      const workOrderId = await openWorkOrder();
      await ctx.db.update(workOrders).set({ status }).where(eq(workOrders.id, workOrderId));
      const payload = issue(itemId, { workOrderId }, 1);
      const reply = await api.send(technician.token, "issue-stock", payload);
      expect(reply.status, status).toBe(409);
      expect(reply.body).toMatchObject({ error: { code: "WORK_ORDER_NOT_OPEN" } });
      expect(await movement(payload.movementId)).toBeUndefined();
    }
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 5n });
  });

  it("refuses a sold vehicle, named directly or through its work order", async () => {
    const itemId = await newPart("Rétroviseur");
    await receive(itemId, 3, 4_000);
    const sold = await seedAsset(ctx.app, director.token, { assetCode: "LT-SOLD" });
    const workOrderId = await openWorkOrder(sold);
    await ctx.db.update(assets).set({ lifecycleStatus: "SOLD" }).where(eq(assets.id, sold));
    for (const target of [{ assetId: sold }, { workOrderId }]) {
      const reply = await api.send(technician.token, "issue-stock", issue(itemId, target, 1));
      expect(reply.status).toBe(409);
      expect(reply.body).toMatchObject({ error: { code: "ASSET_NOT_OPERATIONAL" } });
    }
  });

  it("returns part of an issue cumulative-proportionally, capped at what is still out, and reverses that share", async () => {
    const itemId = await newPart("Bougie");
    await receive(itemId, 4, 2_500);
    const workOrderId = await openWorkOrder();
    const out = issue(itemId, { workOrderId }, 3);
    await api.ok(technician.token, "issue-stock", out);
    const issued = await movement(out.movementId);
    expect(issued?.valueMinor).toBe(-7_500n);

    const first = giveBack(out.movementId, 1);
    const reply = await api.send(technician.token, "return-stock", first);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({ recordStatus: "RETURNED", warnings: [] });
    expect(await movement(first.movementId)).toMatchObject({
      kind: "RETURN",
      quantity: 1,
      valueMinor: 2_500n,
      reversesMovementId: out.movementId,
      assetId,
      workOrderId,
      financialEntryId: first.entryId,
    });
    expect(await postingsOf(first.entryId)).toEqual([
      { lineNo: 1, amountMinor: -2_500n, assetId, workOrderId, category: "PARTS" },
      { lineNo: 2, amountMinor: 2_500n, assetId: null, workOrderId: null, category: "STOCK_PURCHASE" },
    ]);

    const tooMany = await api.send(technician.token, "return-stock", giveBack(out.movementId, 3));
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({
      error: { code: "STOCK_RETURN_EXCEEDS_ISSUE", metadata: { remainingQuantity: 2 } },
    });

    const rest = giveBack(out.movementId, 2);
    await api.ok(technician.token, "return-stock", rest);
    // The returns of the whole issue give back exactly its cost.
    expect((await movement(rest.movementId))?.valueMinor).toBe(5_000n);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 4n, totalValueMinor: 10_000n });
    await expectBucketIsSumOfMovements(itemId);

    const none = await api.send(technician.token, "return-stock", giveBack(out.movementId, 1));
    expect(none.body).toMatchObject({ error: { code: "STOCK_RETURN_EXCEEDS_ISSUE", metadata: { remainingQuantity: 0 } } });
  });

  it("refuses a return against a movement that is not an issue", async () => {
    const itemId = await newPart("Fusible");
    const receiptId = await receive(itemId, 2, 500);
    const reply = await api.send(technician.token, "return-stock", giveBack(receiptId, 1));
    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ error: { code: "INVALID_STATE_TRANSITION" } });
  });

  it("never lets Money cancel an allocation entry: parts come back by a return", async () => {
    const itemId = await newPart("Essuie-glace");
    await receive(itemId, 2, 1_500);
    const payload = issue(itemId, { assetId }, 1);
    await api.ok(technician.token, "issue-stock", payload);
    const reply = await api.send(
      director.token,
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: payload.entryId, reasonCode: "ENTERED_TWICE" },
      { expectedVersion: 1 },
      2,
    );
    expect(reply.status, JSON.stringify(reply.body)).toBe(409);
    expect(reply.body).toMatchObject({ error: { code: "INVALID_STATE_TRANSITION" } });
  });

  it("holds the allocation's shape in the database: only an allocation is 0, an allocation is only 0, its kind never changes", async () => {
    const itemId = await newPart("Liquide de frein");
    await receive(itemId, 2, 2_000);
    const payload = issue(itemId, { assetId }, 1);
    await api.ok(technician.token, "issue-stock", payload);
    const copy = (kind: string, amount: number) =>
      ctx.db.execute(sql`
        insert into financial_entries (id, workspace_id, entry_number, direction, category_id, economic_date,
          branch_id, amount_minor, currency, payment_method, estimate_status, status, created_by_command_id, entry_kind)
        select ${randomUUID()}, workspace_id, entry_number || '-copy', direction, category_id, economic_date,
          branch_id, ${amount}, currency, payment_method, estimate_status, 'SUBMITTED', created_by_command_id, ${kind}
        from financial_entries where id = ${payload.entryId}`);
    await expect(copy("ORDINARY", 0)).rejects.toThrow();
    await expect(copy("ALLOCATION", 500)).rejects.toThrow();
    await expect(
      ctx.db.execute(sql`update financial_entries set entry_kind = 'ORDINARY' where id = ${payload.entryId}`),
    ).rejects.toThrow();
  });

  it("replays an exact retry as the same issue", async () => {
    const itemId = await newPart("Filtre à air");
    await receive(itemId, 5, 2_000);
    const payload = issue(itemId, { assetId }, 1);
    const envelope = { commandId: randomUUID(), idempotencyKey: `issue-${randomUUID()}` };
    const first = await api.send(technician.token, "issue-stock", payload, envelope);
    const again = await api.send(technician.token, "issue-stock", payload, envelope);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ recordId: payload.movementId });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 4n });
  });

  it("refuses the counter, drivers and Finance: issuing is the workshop's", async () => {
    const itemId = await newPart("Lave-glace");
    for (const role of ["CASHIER", "DRIVER", "FINANCE"] as const) {
      const actor = await seedActor(ctx.db, { workspaceId, role });
      const reply = await api.send(actor.token, "issue-stock", issue(itemId, { assetId }, 1));
      expect(reply.status, role).toBe(403);
    }
  });

  it("issues to a vehicle with Maintenance off, and refuses a work order then", async () => {
    const itemId = await newPart("Antigel");
    await receive(itemId, 5, 1_000);
    const workOrderId = await openWorkOrder();
    await setModule(ctx.db, workspaceId, "MAINTENANCE", false);
    try {
      const toOrder = await api.send(technician.token, "issue-stock", issue(itemId, { workOrderId }, 1));
      expect(toOrder.status).toBe(403);
      expect(toOrder.body).toMatchObject({ error: { code: "MODULE_DISABLED", metadata: { module: "MAINTENANCE" } } });
      await api.ok(technician.token, "issue-stock", issue(itemId, { assetId }, 1));
    } finally {
      await setModule(ctx.db, workspaceId, "MAINTENANCE", true);
    }
  });
});

/**
 * Period lock applies to the allocation postings exactly as to expenses
 * (`resolvePostingPeriod`): a locked month's date posts late to the current
 * month, and a locked current month refuses the command. Its own workspace,
 * so the locks touch no other test.
 */
describe("issue-stock under a period lock", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let assetId: string;
  let itemId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    assetId = await seedAsset(ctx.app, director.token);
    itemId = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: itemId, name: "Filtre", unit: "PIECE" });
    await api.ok(director.token, "receive-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity: 10,
      unitPriceMinor: 1_000,
      economicDate: today,
      supplierName: "Akwa",
      paymentMethod: "CASH",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("posts an issue dated in a locked month to the current month, as a late posting", async () => {
    await api.ok(finance.token, "lock-period", { periodCode: "2025-01" });
    const payload = {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      quantity: 1,
      economicDate: "2025-01-15",
      assetId,
    };
    const reply = await api.send(director.token, "issue-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({ warnings: ["LATE_POSTING"] });
    const [row] = await ctx.db
      .select({ isLate: financialEntries.isLatePosting, period: postingPeriods.periodCode })
      .from(financialEntries)
      .innerJoin(postingPeriods, eq(postingPeriods.id, financialEntries.postingPeriodId))
      .where(eq(financialEntries.id, payload.entryId));
    expect(row).toEqual({ isLate: true, period: today.slice(0, 7) });
  });

  it("refuses an issue when the current month is locked, and writes nothing", async () => {
    const [current] = await ctx.db
      .select({ rowVersion: postingPeriods.rowVersion })
      .from(postingPeriods)
      .where(and(eq(postingPeriods.workspaceId, workspaceId), eq(postingPeriods.periodCode, today.slice(0, 7))));
    await api.ok(
      finance.token,
      "lock-period",
      { periodCode: today.slice(0, 7) },
      current === undefined ? {} : { expectedVersion: current.rowVersion },
    );
    const payload = { movementId: randomUUID(), entryId: randomUUID(), itemId, quantity: 1, economicDate: today, assetId };
    const reply = await api.send(director.token, "issue-stock", payload);
    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ error: { code: "PERIOD_LOCKED" } });
    const rows = await ctx.db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.workspaceId, workspaceId), eq(stockMovements.id, payload.movementId)));
    expect(rows).toEqual([]);
  });
});
