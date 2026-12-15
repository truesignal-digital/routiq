import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StockCountListResponse, StockMovementListResponse } from "@routiq/contracts";
import { categories, financialEntries, financialPostings, stockBuckets, stockCounts, stockMovements } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * Slice 6 of the Stock spec (#759): count-stock records what is on the shelf
 * beside the system quantity; a difference waits for an Administrateur and
 * the balance does not move until it is approved. approve-stock-count writes
 * the ADJUSTMENT at the store's average and its allocation entry;
 * reject-stock-count writes nothing but the decision. The counter never
 * decides; Direction decides only an Administrateur's count (Proposed 3).
 */
describe("count-stock, approve-stock-count, reject-stock-count", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let admin: Actor;
  let secondAdmin: Actor;
  let technician: Actor;
  let finance: Actor;
  let assetId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", displayName: "Admin Akwa" });
    secondAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", displayName: "Tech Bonaberi" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    assetId = await seedAsset(ctx.app, director.token, { assetCode: "LT-759" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newPart(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  async function receive(itemId: string, quantity: number, unitPriceMinor: number) {
    await api.ok(technician.token, "receive-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity,
      unitPriceMinor,
      economicDate: today,
      supplierName: "Auto Pièces Akwa",
      paymentMethod: "CASH",
    });
  }

  function count(itemId: string, countedQuantity: number, extra: Record<string, unknown> = {}) {
    return { countId: randomUUID(), itemId, branchCode: "DLA", countedQuantity, ...extra };
  }

  function approval(countId: string, extra: Record<string, unknown> = {}) {
    return { countId, movementId: randomUUID(), entryId: randomUUID(), ...extra };
  }

  async function bucket(itemId: string) {
    const [row] = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId));
    return row;
  }

  async function countRow(id: string) {
    const [row] = await ctx.db.select().from(stockCounts).where(eq(stockCounts.id, id));
    return row;
  }

  async function postingsOf(entryId: string) {
    return ctx.db
      .select({ lineNo: financialPostings.lineNo, amountMinor: financialPostings.amountMinor, category: categories.code })
      .from(financialPostings)
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(eq(financialPostings.financialEntryId, entryId))
      .orderBy(financialPostings.lineNo);
  }

  it("counts 7 where the system says 9: the count waits, asks for a reason, and the balance stays 9", async () => {
    const itemId = await newPart("Filtre à huile 759");
    await receive(itemId, 9, 5_000);

    const noReason = count(itemId, 7);
    const refused = await api.send(technician.token, "count-stock", noReason);
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_REASON_REQUIRED", metadata: { systemQuantity: 9 } } });

    const payload = count(itemId, 7, { reasonCode: "LOST" });
    const done = await api.ok(technician.token, "count-stock", payload);
    expect(done).toMatchObject({ recordId: payload.countId, recordStatus: "SUBMITTED", rowVersion: 1 });
    expect(await countRow(payload.countId)).toMatchObject({
      countedQuantity: 7,
      systemQuantity: 9,
      reasonCode: "LOST",
      status: "SUBMITTED",
      countedByPrincipalId: technician.principalId,
      countedByRole: "TECHNICIAN",
      adjustmentMovementId: null,
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 9n, totalValueMinor: 45_000n });

    const waiting = await api.get(admin.token, `/v1/stock/counts?status=SUBMITTED&itemId=${itemId}`);
    expect(waiting.status).toBe(200);
    expect((waiting.body as StockCountListResponse).items).toEqual([
      expect.objectContaining({
        id: payload.countId,
        status: "SUBMITTED",
        countedQuantity: 7,
        systemQuantity: 9,
        differenceQuantity: -2,
        onHandQuantity: 9,
        reasonCode: "LOST",
        countedBy: expect.objectContaining({ principalId: technician.principalId, displayName: technician.displayName }),
        decidedBy: null,
        item: { id: itemId, name: "Filtre à huile 759", unit: "PIECE" },
      }),
    ]);
  });

  it("refuses the counter, then an Administrateur approves: balance 7, the shrinkage priced at the average, history names counter and approver", async () => {
    const itemId = await newPart("Plaquettes 759");
    await receive(itemId, 9, 5_000);
    const payload = count(itemId, 7, { reasonCode: "DAMAGED" });
    await api.ok(admin.token, "count-stock", payload);

    const byCounter = await api.send(admin.token, "approve-stock-count", approval(payload.countId), { expectedVersion: 1 });
    expect(byCounter.status).toBe(403);
    expect(byCounter.body).toMatchObject({ error: { code: "MAKER_CANNOT_APPROVE" } });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 9n });

    const decision = approval(payload.countId, { note: "Vu au magasin" });
    const done = await api.ok(secondAdmin.token, "approve-stock-count", decision, { expectedVersion: 1 });
    expect(done).toMatchObject({
      recordId: payload.countId,
      recordStatus: "APPROVED",
      rowVersion: 2,
      children: [{ entityType: "financial_entry", id: decision.entryId, status: "POSTED" }],
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 7n, totalValueMinor: 35_000n });

    const [movement] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, decision.movementId));
    expect(movement).toMatchObject({
      kind: "ADJUSTMENT",
      quantity: -2,
      valueMinor: -10_000n,
      reasonCode: "DAMAGED",
      financialEntryId: decision.entryId,
      assetId: null,
    });
    expect(await countRow(payload.countId)).toMatchObject({
      status: "APPROVED",
      decidedByPrincipalId: secondAdmin.principalId,
      decisionNote: "Vu au magasin",
      adjustmentMovementId: decision.movementId,
    });

    // Shrinkage is a cost in "Écarts d'inventaire" and leaves the store's value.
    const [entry] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, decision.entryId));
    expect(entry).toMatchObject({ entryKind: "ALLOCATION", amountMinor: 0n, status: "POSTED" });
    expect(await postingsOf(decision.entryId)).toEqual([
      { lineNo: 1, amountMinor: 10_000n, category: "STOCK_ADJUSTMENT" },
      { lineNo: 2, amountMinor: -10_000n, category: "STOCK_PURCHASE" },
    ]);

    const history = await api.get(technician.token, `/v1/inventory-items/${itemId}/movements?group=COUNTS`);
    expect(history.status).toBe(200);
    expect((history.body as StockMovementListResponse).items).toEqual([
      expect.objectContaining({
        id: decision.movementId,
        kind: "ADJUSTMENT",
        quantity: -2,
        count: {
          id: payload.countId,
          countedQuantity: 7,
          systemQuantity: 9,
          reasonCode: "DAMAGED",
          reasonText: null,
          countedBy: expect.objectContaining({ principalId: admin.principalId, displayName: admin.displayName }),
          approvedBy: expect.objectContaining({ principalId: secondAdmin.principalId, displayName: secondAdmin.displayName }),
        },
      }),
    ]);
    // A part's full history still lists receipts without a count.
    const all = await api.get(technician.token, `/v1/inventory-items/${itemId}/movements`);
    const kinds = (all.body as StockMovementListResponse).items.map((row) => [row.kind, row.count ?? null]);
    expect(kinds).toContainEqual(["RECEIPT", null]);

    const detail = await api.get(admin.token, `/v1/stock/movements/${decision.movementId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ kind: "ADJUSTMENT", reasonCode: "DAMAGED" });
  });

  it("Direction decides an Administrateur's count, never a Technicien's", async () => {
    const itemId = await newPart("Courroie 759");
    await receive(itemId, 4, 3_000);
    const byTech = count(itemId, 5, { reasonCode: "FOUND" });
    await api.ok(technician.token, "count-stock", byTech);
    const refused = await api.send(director.token, "approve-stock-count", approval(byTech.countId), { expectedVersion: 1 });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_ADMIN_DECIDES" } });
    const refusedReject = await api.send(
      director.token,
      "reject-stock-count",
      { countId: byTech.countId, reason: "Non" },
      { expectedVersion: 1 },
    );
    expect(refusedReject.body).toMatchObject({ error: { code: "STOCK_COUNT_ADMIN_DECIDES" } });

    await api.ok(admin.token, "reject-stock-count", { countId: byTech.countId, reason: "Recompter demain" }, { expectedVersion: 1 });
    // Another one, by an Administrateur: Direction approves it. Found stock
    // lowers the count-difference cost and adds to the store's value.
    const byAdmin = count(itemId, 5, { reasonCode: "FOUND" });
    await api.ok(admin.token, "count-stock", byAdmin);
    const decision = approval(byAdmin.countId);
    await api.ok(director.token, "approve-stock-count", decision, { expectedVersion: 1 });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 5n, totalValueMinor: 15_000n });
    expect(await postingsOf(decision.entryId)).toEqual([
      { lineNo: 1, amountMinor: -3_000n, category: "STOCK_ADJUSTMENT" },
      { lineNo: 2, amountMinor: 3_000n, category: "STOCK_PURCHASE" },
    ]);
  });

  async function submit(by: Actor, itemId: string, countedQuantity: number) {
    const payload = count(itemId, countedQuantity, { reasonCode: "ENTRY_ERROR" });
    await api.ok(by.token, "count-stock", payload);
    return payload;
  }

  it("a rejected count writes no movement and the balance is untouched; it cannot be decided twice", async () => {
    const itemId = await newPart("Ampoule 759");
    await receive(itemId, 3, 1_000);
    const payload = await submit(technician, itemId, 1);
    await api.ok(admin.token, "reject-stock-count", { countId: payload.countId, reason: "Mauvais rayon" }, { expectedVersion: 1 });
    expect(await countRow(payload.countId)).toMatchObject({
      status: "REJECTED",
      rejectedReason: "Mauvais rayon",
      decidedByPrincipalId: admin.principalId,
      adjustmentMovementId: null,
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 3n });
    const again = await api.send(admin.token, "approve-stock-count", approval(payload.countId), { expectedVersion: 2 });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: { code: "INVALID_STATE_TRANSITION" } });
  });

  it("a count equal to the system is approved at once, with no movement and no reason", async () => {
    const itemId = await newPart("Joint 759");
    await receive(itemId, 4, 2_000);
    const payload = count(itemId, 4);
    const done = await api.ok(technician.token, "count-stock", payload);
    expect(done.recordStatus).toBe("APPROVED");
    expect(await countRow(payload.countId)).toMatchObject({ status: "APPROVED", reasonCode: null, adjustmentMovementId: null });
    const movements = await ctx.db.select().from(stockMovements).where(eq(stockMovements.itemId, itemId));
    expect(movements.map((row) => row.kind)).toEqual(["RECEIPT"]);
  });

  it("a recount to zero sets the value to 0; a never-priced part found by a count writes no entry", async () => {
    const itemId = await newPart("Bougie 759");
    await receive(itemId, 3, 1_001); // 3 003 over 3
    const empty = await submit(technician, itemId, 0);
    const decision = approval(empty.countId);
    await api.ok(admin.token, "approve-stock-count", decision, { expectedVersion: 1 });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 0n, totalValueMinor: 0n });
    expect(await postingsOf(decision.entryId)).toEqual([
      { lineNo: 1, amountMinor: 3_003n, category: "STOCK_ADJUSTMENT" },
      { lineNo: 2, amountMinor: -3_003n, category: "STOCK_PURCHASE" },
    ]);

    // Opening stock: a part already on the shelf at go-live enters by a count, at 0.
    const opening = await newPart("Rétroviseur 759");
    const found = count(opening, 2, { reasonCode: "FOUND" });
    await api.ok(technician.token, "count-stock", found);
    const free = approval(found.countId);
    const done = await api.send(admin.token, "approve-stock-count", free, { expectedVersion: 1 });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ children: [] });
    expect(await bucket(opening)).toMatchObject({ qtyOnHand: 2n, totalValueMinor: 0n });
    const [movement] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, free.movementId));
    expect(movement).toMatchObject({ quantity: 2, valueMinor: 0n, financialEntryId: null });
    expect(await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, free.entryId))).toEqual([]);
  });

  it("a stale count: approval applies counted − on hand at approval, not the difference seen at count time", async () => {
    const itemId = await newPart("Filtre à air 759");
    await receive(itemId, 9, 1_000);
    const payload = await submit(technician, itemId, 7); // −2 when counted
    // One part leaves for a vehicle before the decision: the store holds 8.
    await api.ok(technician.token, "issue-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      quantity: 1,
      economicDate: today,
      assetId,
    });
    const listed = await api.get(admin.token, `/v1/stock/counts?status=SUBMITTED&itemId=${itemId}`);
    expect((listed.body as StockCountListResponse).items[0]).toMatchObject({ systemQuantity: 9, onHandQuantity: 8 });

    const decision = approval(payload.countId);
    await api.ok(admin.token, "approve-stock-count", decision, { expectedVersion: 1 });
    const [movement] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, decision.movementId));
    expect(movement).toMatchObject({ quantity: -1, valueMinor: -1_000n });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 7n, totalValueMinor: 7_000n });
  });

  it("counts are read by the Administrateur, the Technicien and Direction, not Finance; Direction may not count", async () => {
    expect((await api.get(director.token, "/v1/stock/counts")).status).toBe(200);
    expect((await api.get(technician.token, "/v1/stock/counts?status=APPROVED")).status).toBe(200);
    expect((await api.get(finance.token, "/v1/stock/counts")).status).toBe(403);
    expect((await api.get(admin.token, "/v1/stock/counts?status=WAITING")).status).toBe(400);
    const itemId = await newPart("Essuie-glace 759");
    const byDirector = await api.send(director.token, "count-stock", count(itemId, 1, { reasonCode: "FOUND" }));
    expect(byDirector.status).toBe(403);
  });

  it("pages counts newest first with a keyset cursor", async () => {
    const itemId = await newPart("Rondelle 759");
    const ids: string[] = [];
    for (let i = 1; i <= 3; i += 1) ids.push((await submit(technician, itemId, i)).countId);
    const first = await api.get(admin.token, `/v1/stock/counts?itemId=${itemId}&limit=2`);
    const page1 = first.body as StockCountListResponse;
    expect(page1.items.map((row) => row.id)).toEqual([ids[2], ids[1]]);
    expect(page1.nextCursor).not.toBeNull();
    const second = await api.get(admin.token, `/v1/stock/counts?itemId=${itemId}&limit=2&cursor=${page1.nextCursor}`);
    const page2 = second.body as StockCountListResponse;
    expect(page2.items.map((row) => row.id)).toEqual([ids[0]]);
    expect(page2.nextCursor).toBeNull();
  });
});
