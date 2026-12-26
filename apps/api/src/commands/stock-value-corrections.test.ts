import { randomUUID } from "node:crypto";
import type { StockLedgerResponse } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditEvents,
  branches,
  categories,
  financialEntries,
  financialPostings,
  postingPeriods,
  stockBuckets,
  stockCounts,
  stockLocations,
  stockMovements,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * A store that owes units (docs/specs/stock.md, "Arithmetic of a store below
 * zero"). Units that arrive close what is owed first, at the value the
 * take-outs booked, and the
 * difference is posted as a value correction: an ADJUSTMENT of no unit with its
 * allocation entry. So no command leaves units on hand worth less than nothing,
 * and any command brings back a store that an older one left that way.
 */
describe("value corrections of a store that owed units", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let douala: string;
  let yaounde: string;
  let director: Actor;
  let admin: Actor;
  let finance: Actor;
  let technician: Actor;
  let yaoundeTechnician: Actor;
  let assetId: string;
  let yaoundeAssetId: string;
  let supplierId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    douala = seeded.branch.id;
    const [other] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    yaounde = other!.id;
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    yaoundeTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [yaounde] });
    assetId = await seedAsset(ctx.app, director.token, { assetCode: "LT-DLA" });
    yaoundeAssetId = await seedAsset(ctx.app, director.token, { assetCode: "LT-YDE", branchCode: "YDE" });
    supplierId = randomUUID();
    await api.ok(admin.token, "register-supplier", { supplierId, displayName: "Garage Akwa", kind: "PARTS_SELLER" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newPart(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  function receipt(itemId: string, quantity: number, unitPriceMinor: number) {
    return {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity,
      unitPriceMinor,
      economicDate: today,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    };
  }

  function issue(itemId: string, quantity: number, onAsset = assetId) {
    return { movementId: randomUUID(), entryId: randomUUID(), itemId, quantity, economicDate: today, assetId: onAsset };
  }

  /** 1 bought at 150 000, 6 taken out: the store owes 5, booked at 750 000. */
  async function owingFive(name: string): Promise<string> {
    const itemId = await newPart(name);
    await api.ok(director.token, "receive-stock", receipt(itemId, 1, 150_000));
    await api.ok(technician.token, "issue-stock", issue(itemId, 6));
    expect(await store(itemId)).toMatchObject({ quantity: -5, value: -750_000 });
    return itemId;
  }

  /**
   * What an older `receive-stock` or `record-opening-stock` left: units entered
   * at their price over a shortfall, with no correction beside them.
   */
  async function broken(name: string, quantity: number, valueMinor: number): Promise<string> {
    const itemId = await owingFive(name);
    const [row] = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId));
    const [last] = (
      await ctx.db.execute(sql`select max(movement_number)::int as n from stock_movements where workspace_id = ${workspaceId}`)
    ).rows as [{ n: number }];
    await ctx.db.insert(stockMovements).values({
      id: randomUUID(),
      workspaceId,
      movementNumber: last.n + 1_000_000,
      kind: "RECEIPT",
      itemId,
      locationId: row!.locationId,
      quantity: quantity + 5,
      valueMinor: BigInt(valueMinor + 750_000),
      economicDate: today,
      reasonCode: "OPENING_STOCK",
      createdByCommandId: row!.createdByCommandId,
    });
    await ctx.db
      .update(stockBuckets)
      .set({ qtyOnHand: BigInt(quantity), totalValueMinor: BigInt(valueMinor), lastUnitCostMinor: BigInt(Math.round(valueMinor / quantity)) })
      .where(eq(stockBuckets.itemId, itemId));
    return itemId;
  }

  async function store(itemId: string, branchId = douala) {
    const [row] = await ctx.db
      .select({ bucket: stockBuckets })
      .from(stockBuckets)
      .innerJoin(stockLocations, eq(stockLocations.id, stockBuckets.locationId))
      .where(and(eq(stockBuckets.itemId, itemId), eq(stockLocations.branchId, branchId)));
    const rows = await ctx.db
      .select({ quantity: stockMovements.quantity, valueMinor: stockMovements.valueMinor })
      .from(stockMovements)
      .where(and(eq(stockMovements.itemId, itemId), eq(stockMovements.locationId, row!.bucket.locationId)));
    // The bucket is only a cache of the ledger, whatever wrote it.
    expect(row!.bucket.qtyOnHand).toBe(rows.reduce((sum, { quantity }) => sum + BigInt(quantity), 0n));
    expect(row!.bucket.totalValueMinor).toBe(rows.reduce((sum, { valueMinor }) => sum + valueMinor, 0n));
    return {
      quantity: Number(row!.bucket.qtyOnHand),
      value: Number(row!.bucket.totalValueMinor),
      lastUnitCost: Number(row!.bucket.lastUnitCostMinor),
    };
  }

  /** The part's movements in the order they took their numbers. */
  async function movements(itemId: string) {
    return ctx.db
      .select()
      .from(stockMovements)
      .where(eq(stockMovements.itemId, itemId))
      .orderBy(stockMovements.movementNumber);
  }

  async function corrections(itemId: string) {
    return (await movements(itemId)).filter((row) => row.reasonCode === "VALUE_CORRECTION");
  }

  async function postingsOf(entryId: string) {
    const rows = await ctx.db
      .select({ amountMinor: financialPostings.amountMinor, category: categories.code, assetId: financialPostings.assetId })
      .from(financialPostings)
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(eq(financialPostings.financialEntryId, entryId))
      .orderBy(financialPostings.lineNo);
    return rows.map((row) => ({ ...row, amountMinor: Number(row.amountMinor) }));
  }

  /** What Money says: the company's total, what the stores hold in it, the count differences and one vehicle's cost. */
  async function money(onAsset = assetId) {
    const rows = await ctx.db
      .select({ amountMinor: financialPostings.amountMinor, category: categories.code, assetId: financialPostings.assetId })
      .from(financialPostings)
      .innerJoin(financialEntries, eq(financialEntries.id, financialPostings.financialEntryId))
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(and(eq(financialPostings.workspaceId, workspaceId), eq(financialEntries.status, "POSTED")));
    const total = (keep: (row: (typeof rows)[number]) => boolean) =>
      rows.filter(keep).reduce((sum, row) => sum + Number(row.amountMinor), 0);
    return {
      company: total(() => true),
      stock: total((row) => row.category === "STOCK_PURCHASE"),
      differences: total((row) => row.category === "STOCK_ADJUSTMENT"),
      vehicle: total((row) => row.assetId === onAsset),
    };
  }

  async function changeInMoney(act: () => Promise<unknown>, onAsset = assetId) {
    const before = await money(onAsset);
    await act();
    const after = await money(onAsset);
    return {
      company: after.company - before.company,
      stock: after.stock - before.stock,
      differences: after.differences - before.differences,
      vehicle: after.vehicle - before.vehicle,
    };
  }

  it("a receipt closes the shortfall at what was booked, and the unit left is worth its own price", async () => {
    const itemId = await owingFive("Pneu");
    const payload = receipt(itemId, 6, 120_000);
    let reply: Awaited<ReturnType<typeof api.send>> | undefined;
    const change = await changeInMoney(async () => {
      reply = await api.send(director.token, "receive-stock", payload);
    });
    expect(reply?.status, JSON.stringify(reply?.body)).toBe(200);
    expect(await store(itemId)).toEqual({ quantity: 1, value: 120_000, lastUnitCost: 120_000 });

    const rows = await movements(itemId);
    expect(rows.map((row) => [row.kind, row.quantity, Number(row.valueMinor)])).toEqual([
      ["RECEIPT", 1, 150_000],
      ["ISSUE", -6, -900_000],
      ["RECEIPT", 6, 720_000],
      ["ADJUSTMENT", 0, 150_000],
    ]);
    const correction = rows[3]!;
    expect(correction).toMatchObject({ reasonCode: "VALUE_CORRECTION", economicDate: today, assetId: null, flags: [] });
    expect(reply?.body.children).toEqual([
      expect.objectContaining({ id: payload.entryId }),
      expect.objectContaining({ entityType: "financial_entry", id: correction.financialEntryId, status: "POSTED" }),
    ]);
    expect(await postingsOf(correction.financialEntryId!)).toEqual([
      { category: "STOCK_ADJUSTMENT", amountMinor: -150_000, assetId: null },
      { category: "STOCK_PURCHASE", amountMinor: 150_000, assetId: null },
    ]);
    // The invoice is all the company spent; the 5 units cost 30 000 less each than the vehicle was charged.
    expect(change).toEqual({ company: 720_000, stock: 870_000, differences: -150_000, vehicle: 0 });

    const [event] = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, correction.id));
    expect(event).toMatchObject({
      eventType: "stock_movement.adjusted",
      afterState: { valueMinor: 150_000, causedByMovementId: payload.movementId },
    });
  });

  it("a retried receipt writes its correction once", async () => {
    const itemId = await owingFive("Pneu relancé");
    const payload = receipt(itemId, 6, 120_000);
    const envelope = { commandId: randomUUID(), idempotencyKey: `receipt-${randomUUID()}` };
    const first = await api.send(director.token, "receive-stock", payload, envelope);
    const again = await api.send(director.token, "receive-stock", payload, envelope);
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(await corrections(itemId)).toHaveLength(1);
    expect(await store(itemId)).toMatchObject({ quantity: 1, value: 120_000 });
  });

  it("two receipts of one shortfall at once keep the store equal to its movements", async () => {
    const itemId = await owingFive("Pneu à deux");
    await Promise.all([
      api.ok(director.token, "receive-stock", receipt(itemId, 3, 120_000)),
      api.ok(director.token, "receive-stock", receipt(itemId, 3, 120_000)),
    ]);
    expect(await store(itemId)).toMatchObject({ quantity: 1, value: 120_000 });
  });

  it("a receipt too small for the shortfall leaves the rest owed at the booked price, and one at that price corrects nothing", async () => {
    const itemId = await owingFive("Pneu partiel");
    await api.ok(director.token, "receive-stock", receipt(itemId, 2, 120_000));
    expect(await store(itemId)).toEqual({ quantity: -3, value: -450_000, lastUnitCost: 150_000 });
    expect(await corrections(itemId)).toHaveLength(1);
    await api.ok(director.token, "receive-stock", receipt(itemId, 4, 150_000));
    expect(await store(itemId)).toMatchObject({ quantity: 1, value: 150_000 });
    expect(await corrections(itemId)).toHaveLength(1);
  });

  it("opening stock over units taken out before it is worth its own price", async () => {
    const itemId = await newPart("Filtre");
    await api.ok(technician.token, "issue-stock", issue(itemId, 3));
    const opening = { movementId: randomUUID(), itemId, branchCode: "DLA", quantity: 10, unitPriceMinor: 5_000, economicDate: today };
    const change = await changeInMoney(() => api.ok(director.token, "record-opening-stock", opening));
    expect(await store(itemId)).toEqual({ quantity: 7, value: 35_000, lastUnitCost: 5_000 });
    // The 3 units nobody had priced are a difference; no vehicle's posted cost changes.
    expect(change).toEqual({ company: 0, stock: -15_000, differences: 15_000, vehicle: 0 });
  });

  it("a delivery with the item on two lines corrects each from what the one before left", async () => {
    const itemId = await owingFive("Pneu commandé");
    const line = (quantity: number, unitPriceMinor: number) => ({ lineKey: randomUUID(), itemId, quantity, unitPriceMinor });
    const lines = [line(2, 120_000), line(4, 130_000)];
    const ids = { orderId: randomUUID(), revisionId: randomUUID() };
    await api.ok(technician.token, "submit-purchase-order", { ...ids, branchCode: "DLA", supplierId, lines });
    await api.ok(admin.token, "approve-purchase-order", ids, { expectedVersion: 1 });
    await api.ok(technician.token, "receive-purchase-order", {
      orderId: ids.orderId,
      receiptId: randomUUID(),
      entryId: randomUUID(),
      economicDate: today,
      lines: lines.map(({ lineKey, quantity }) => ({ lineKey, movementId: randomUUID(), quantity })),
      refusals: [],
    });
    expect(await store(itemId)).toMatchObject({ quantity: 1, value: 130_000 });
    expect((await corrections(itemId)).map((row) => Number(row.valueMinor))).toEqual([60_000, 60_000]);
  });

  it("a return over a shortfall gives back what the issue cost, and the store keeps no negative value", async () => {
    const itemId = await owingFive("Pneu rendu");
    const dear = issue(itemId, 1);
    await api.ok(technician.token, "issue-stock", dear);
    await api.ok(director.token, "receive-stock", receipt(itemId, 7, 100_000));
    expect(await store(itemId)).toMatchObject({ quantity: 1, value: 100_000 });
    const out = issue(itemId, 3);
    await api.ok(technician.token, "issue-stock", out);
    expect(await store(itemId)).toMatchObject({ quantity: -2, value: -200_000 });
    await api.ok(technician.token, "return-stock", {
      movementId: randomUUID(), entryId: randomUUID(), issueMovementId: dear.movementId, quantity: 1, economicDate: today,
    });
    await api.ok(technician.token, "return-stock", {
      movementId: randomUUID(), entryId: randomUUID(), issueMovementId: out.movementId, quantity: 2, economicDate: today,
    });
    expect(await store(itemId)).toEqual({ quantity: 1, value: 100_000, lastUnitCost: 100_000 });
    // The unit that had cost 150 000 closed one booked at 100 000.
    expect((await corrections(itemId)).map((row) => Number(row.valueMinor))).toEqual([300_000, -50_000]);
  });

  it("cancelling a dear receipt brings the units it leaves up to 0, never below", async () => {
    const itemId = await newPart("Pneu annulé");
    const dear = receipt(itemId, 1, 150_000);
    await api.ok(director.token, "receive-stock", dear);
    await api.ok(director.token, "receive-stock", receipt(itemId, 3, 10_000));
    await api.ok(technician.token, "issue-stock", issue(itemId, 2));
    expect(await store(itemId)).toMatchObject({ quantity: 2, value: 90_000 });
    await api.ok(director.token, "reverse-stock-receipt", {
      receiptMovementId: dear.movementId, reversalMovementId: randomUUID(), reversalEntryId: randomUUID(), reasonCode: "ENTERED_TWICE",
    });
    expect(await store(itemId)).toMatchObject({ quantity: 1, value: 0 });
    expect((await corrections(itemId)).map((row) => Number(row.valueMinor))).toEqual([60_000]);
  });

  it("a delivery after a cancelled receipt left an empty store owing keeps its price", async () => {
    const itemId = await newPart("Filtre dû");
    const dear = receipt(itemId, 10, 200);
    await api.ok(director.token, "receive-stock", receipt(itemId, 10, 100));
    await api.ok(director.token, "receive-stock", dear);
    await api.ok(technician.token, "issue-stock", issue(itemId, 10));
    await api.ok(director.token, "reverse-stock-receipt", {
      receiptMovementId: dear.movementId, reversalMovementId: randomUUID(), reversalEntryId: randomUUID(), reasonCode: "ENTERED_TWICE",
    });
    expect(await store(itemId)).toMatchObject({ quantity: 0, value: -500 });
    const change = await changeInMoney(() => api.ok(director.token, "receive-stock", receipt(itemId, 5, 100)));
    expect(await store(itemId)).toEqual({ quantity: 5, value: 500, lastUnitCost: 100 });
    expect((await corrections(itemId)).map((row) => Number(row.valueMinor))).toEqual([500]);
    expect(change).toEqual({ company: 500, stock: 1_000, differences: -500, vehicle: 0 });
  });

  describe("a store an older command left with units worth less than nothing", () => {
    it("is brought back by a take-out, which costs the vehicle nothing", async () => {
      const itemId = await broken("Faute de prix", 2, -18_000);
      const payload = issue(itemId, 1);
      const change = await changeInMoney(() => api.ok(technician.token, "issue-stock", payload));
      expect(await store(itemId)).toMatchObject({ quantity: 1, value: 0 });
      expect((await movements(itemId)).find((row) => row.id === payload.movementId)).toMatchObject({ quantity: -1, valueMinor: 0n });
      expect(change).toEqual({ company: 0, stock: 18_000, differences: -18_000, vehicle: 0 });
    });

    it("is brought back by a receipt, and the units it brings keep their price", async () => {
      const itemId = await broken("Réception après", 1, -30_000);
      await api.ok(director.token, "receive-stock", receipt(itemId, 1, 40_000));
      expect(await store(itemId)).toMatchObject({ quantity: 2, value: 40_000 });
    });

    it("is brought back by a dispatch, which was refused before", async () => {
      const itemId = await broken("À transférer", 2, -18_000);
      const transferId = randomUUID();
      const lineKey = randomUUID();
      await api.ok(yaoundeTechnician.token, "submit-transfer-order", {
        transferId, sourceBranchCode: "DLA", destinationBranchCode: "YDE", lines: [{ lineKey, itemId, quantity: 2 }],
      });
      await api.ok(admin.token, "approve-transfer-order", { transferId }, { expectedVersion: 1 });
      const move = () => ({ transferId, economicDate: today, lines: [{ lineKey, movementId: randomUUID(), quantity: 2 }] });
      expect(await api.ok(technician.token, "dispatch-transfer", move())).toMatchObject({
        recordStatus: "IN_TRANSIT",
        children: [{ entityType: "financial_entry", status: "POSTED" }],
      });
      expect(await store(itemId)).toMatchObject({ quantity: 0, value: 0 });
      await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", {
        ...move(), confirmationId: randomUUID(), sourceEntryId: randomUUID(), destinationEntryId: randomUUID(),
      });
      expect(await store(itemId, yaounde)).toMatchObject({ quantity: 2, value: 0 });
    });

    it("is brought back by a count that matches, at once and once, with the count naming the correction", async () => {
      const itemId = await broken("Compté juste", 1, -30_000);
      const payload = { countId: randomUUID(), itemId, branchCode: "DLA", countedQuantity: 1 };
      const envelope = { commandId: randomUUID(), idempotencyKey: `count-${randomUUID()}` };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const reply = await api.send(technician.token, "count-stock", payload, envelope);
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        expect(reply.body.recordStatus).toBe("APPROVED");
      }
      expect(await store(itemId)).toMatchObject({ quantity: 1, value: 0 });
      const [correction, ...others] = await corrections(itemId);
      expect(others).toEqual([]);
      const [count] = await ctx.db.select().from(stockCounts).where(eq(stockCounts.id, payload.countId));
      expect(count).toMatchObject({ status: "APPROVED", reasonCode: null, adjustmentMovementId: correction!.id });
    });

    it("is brought back by an approved count that differs", async () => {
      const itemId = await broken("Compté autrement", 1, -30_000);
      const countId = randomUUID();
      await api.ok(technician.token, "count-stock", { countId, itemId, branchCode: "DLA", countedQuantity: 2, reasonCode: "FOUND" });
      expect(await store(itemId)).toMatchObject({ quantity: 1, value: -30_000 });
      await api.ok(admin.token, "approve-stock-count", { countId, movementId: randomUUID(), entryId: randomUUID() }, { expectedVersion: 1 });
      expect(await store(itemId)).toEqual({ quantity: 2, value: 0, lastUnitCost: 0 });
    });
  });

  it("a transfer's arrival closes the destination's shortfall, on the destination's branch", async () => {
    const itemId = await newPart("Pneu transféré");
    await api.ok(director.token, "receive-stock", receipt(itemId, 4, 100_000));
    await api.ok(yaoundeTechnician.token, "issue-stock", issue(itemId, 1, yaoundeAssetId));
    expect(await store(itemId, yaounde)).toMatchObject({ quantity: -1, value: 0 });
    const transferId = randomUUID();
    const lineKey = randomUUID();
    await api.ok(yaoundeTechnician.token, "submit-transfer-order", {
      transferId, sourceBranchCode: "DLA", destinationBranchCode: "YDE", lines: [{ lineKey, itemId, quantity: 3 }],
    });
    await api.ok(admin.token, "approve-transfer-order", { transferId }, { expectedVersion: 1 });
    const move = () => ({ transferId, economicDate: today, lines: [{ lineKey, movementId: randomUUID(), quantity: 3 }] });
    await api.ok(technician.token, "dispatch-transfer", move());
    const change = await changeInMoney(
      () =>
        api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", {
          ...move(), confirmationId: randomUUID(), sourceEntryId: randomUUID(), destinationEntryId: randomUUID(),
        }),
      yaoundeAssetId,
    );
    expect(await store(itemId, yaounde)).toMatchObject({ quantity: 2, value: 200_000 });
    expect(change).toEqual({ company: 0, stock: -100_000, differences: 100_000, vehicle: 0 });
    const [correction] = await corrections(itemId);
    const [entry] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, correction!.financialEntryId!));
    expect(entry).toMatchObject({ branchId: yaounde, entryKind: "ALLOCATION", amountMinor: 0n });
  });

  it("the movement list shows a correction with no count, so it is not read as one", async () => {
    const itemId = await owingFive("Pneu lu");
    await api.ok(director.token, "receive-stock", receipt(itemId, 6, 120_000));
    const reply = await api.get(director.token, `/v1/stock/movements?itemId=${itemId}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const row = (reply.body as StockLedgerResponse).items.find(({ kind }) => kind === "ADJUSTMENT");
    expect(row).toMatchObject({ quantity: 0, valueMinor: 150_000 });
    expect(row?.count ?? null).toBeNull();
  });

  it("the item's history of counts leaves out a correction nobody counted", async () => {
    const itemId = await owingFive("Pneu sans inventaire");
    await api.ok(director.token, "receive-stock", receipt(itemId, 6, 120_000));
    const countId = randomUUID();
    await api.ok(technician.token, "count-stock", { countId, itemId, branchCode: "DLA", countedQuantity: 3, reasonCode: "FOUND" });
    await api.ok(admin.token, "approve-stock-count", { countId, movementId: randomUUID(), entryId: randomUUID() }, { expectedVersion: 1 });
    const reply = await api.get(director.token, `/v1/inventory-items/${itemId}/movements?group=COUNTS`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const { items } = reply.body as StockLedgerResponse;
    expect(items.map(({ count }) => count?.id)).toEqual([countId]);
  });

  // Last: it locks the company's current month.
  it("is refused with its movement in a locked month, and nothing is written", async () => {
    const itemId = await newPart("Mois fermé");
    await api.ok(technician.token, "issue-stock", issue(itemId, 3));
    const periodCode = today.slice(0, 7);
    const [current] = await ctx.db
      .select({ rowVersion: postingPeriods.rowVersion })
      .from(postingPeriods)
      .where(and(eq(postingPeriods.workspaceId, workspaceId), eq(postingPeriods.periodCode, periodCode)));
    await api.ok(finance.token, "lock-period", { periodCode }, { expectedVersion: current!.rowVersion });
    const reply = await api.send(director.token, "receive-stock", receipt(itemId, 10, 5_000));
    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ error: { code: "PERIOD_LOCKED" } });
    expect(await store(itemId)).toMatchObject({ quantity: -3, value: 0 });
  });
});
