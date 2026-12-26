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
 * Owner decision for #843 (2026-12-17): a count the balance has moved past,
 * even by moves that net to zero, is refused with STOCK_COUNT_STALE.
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

  it.each([1_000, 2_000])("clears residual value after reversing a %i XAF receipt with no units left", async (price) => {
    const itemId = await newPart(`Recount ${price}`);
    const receiptMovementId = await receive(itemId, 1, price);
    await receive(itemId, 1, 3_000 - price);
    await api.ok(technician.token, "issue-stock", {
      movementId: randomUUID(), entryId: randomUUID(), itemId, assetId, quantity: 1, economicDate: today,
    });
    await api.ok(director.token, "reverse-stock-receipt", {
      receiptMovementId, reversalMovementId: randomUUID(), reversalEntryId: randomUUID(), reasonCode: "ENTERED_TWICE",
    });
    const residual = BigInt(1_500 - price);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 0n, totalValueMinor: residual });
    const recount = count(itemId, 0);
    expect(await api.ok(technician.token, "count-stock", recount)).toMatchObject({ recordStatus: "SUBMITTED" });
    expect(await countRow(recount.countId)).toMatchObject({ reasonCode: "VALUE_CORRECTION" });
    expect(await bucket(itemId)).toMatchObject({ totalValueMinor: residual });

    const decision = approval(recount.countId);
    await api.ok(admin.token, "approve-stock-count", decision, { expectedVersion: 1 });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 0n, totalValueMinor: 0n });
    const [movement] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, decision.movementId));
    expect(movement).toMatchObject({ kind: "ADJUSTMENT", quantity: 0, valueMinor: -residual, financialEntryId: decision.entryId });
    expect(await postingsOf(decision.entryId)).toEqual([
      { lineNo: 1, amountMinor: residual, category: "STOCK_ADJUSTMENT" },
      { lineNo: 2, amountMinor: -residual, category: "STOCK_PURCHASE" },
    ]);
    const history = await api.get(technician.token, `/v1/inventory-items/${itemId}/movements?group=COUNTS`);
    expect(history.status).toBe(200);
    expect(history.body).toMatchObject({
      items: [{ id: decision.movementId, quantity: 0, valueMinor: null, count: { reasonCode: "VALUE_CORRECTION" } }],
    });
    const detail = await api.get(admin.token, `/v1/stock/movements/${decision.movementId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ quantity: 0, reasonCode: "VALUE_CORRECTION", valueMinor: Number(-residual) });
    const clean = count(itemId, 0);
    expect(await api.ok(technician.token, "count-stock", clean)).toMatchObject({ recordStatus: "APPROVED" });
    expect(await countRow(clean.countId)).toMatchObject({ adjustmentMovementId: null });
  });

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

  describe("stale counts (#843)", () => {
    async function issueOne(itemId: string, quantity = 1) {
      await api.ok(technician.token, "issue-stock", {
        movementId: randomUUID(),
        entryId: randomUUID(),
        itemId,
        quantity,
        economicDate: today,
        assetId,
      });
    }

    async function movementsOf(itemId: string) {
      return ctx.db.select().from(stockMovements).where(eq(stockMovements.itemId, itemId));
    }

    async function listed(itemId: string) {
      const reply = await api.get(admin.token, `/v1/stock/counts?itemId=${itemId}`);
      expect(reply.status).toBe(200);
      return (reply.body as StockCountListResponse).items;
    }

    async function expectNothingWritten(itemId: string, decision: ReturnType<typeof approval>, before: number) {
      expect(await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, decision.movementId))).toEqual([]);
      expect(await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, decision.entryId))).toEqual([]);
      expect(await postingsOf(decision.entryId)).toEqual([]);
      expect(await movementsOf(itemId)).toHaveLength(before);
    }

    it("records the balance's row version on the count", async () => {
      const itemId = await newPart("Filtre gasoil 843");
      await receive(itemId, 9, 1_000);
      const payload = await submit(technician, itemId, 7);
      const store = await bucket(itemId);
      expect(store).toBeDefined();
      expect(await countRow(payload.countId)).toMatchObject({ bucketRowVersion: store?.rowVersion });
    });

    it("refuses an outdated count without writing, then accepts a fresh count after rejection", async () => {
      const itemId = await newPart("Filtre à air 843");
      await receive(itemId, 9, 1_000);
      const payload = await submit(technician, itemId, 7); // −2 when counted
      expect((await listed(itemId))[0]).toMatchObject({ id: payload.countId, stale: false });
      await issueOne(itemId, 4); // the store holds 5
      expect((await listed(itemId))[0]).toMatchObject({ systemQuantity: 9, onHandQuantity: 5, stale: true });

      const before = (await movementsOf(itemId)).length;
      const decision = approval(payload.countId);
      const refused = await api.send(admin.token, "approve-stock-count", decision, { expectedVersion: 1 });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        error: { code: "STOCK_COUNT_STALE", metadata: { systemQuantity: 9, onHandQuantity: 5, versionRecorded: true } },
      });
      await expectNothingWritten(itemId, decision, before);
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 5n, totalValueMinor: 5_000n });
      expect(await countRow(payload.countId)).toMatchObject({ status: "SUBMITTED", rowVersion: 1, adjustmentMovementId: null });

      await api.ok(admin.token, "reject-stock-count", { countId: payload.countId, reason: "Recompter" }, { expectedVersion: 1 });
      expect(await countRow(payload.countId)).toMatchObject({ status: "REJECTED" });
      expect((await listed(itemId)).find((row) => row.id === payload.countId)).toMatchObject({ stale: false });

      const recount = await submit(technician, itemId, 3);
      expect(await countRow(recount.countId)).toMatchObject({ systemQuantity: 5, countedQuantity: 3 });
      const fresh = approval(recount.countId);
      await api.ok(admin.token, "approve-stock-count", fresh, { expectedVersion: 1 });
      const [movement] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, fresh.movementId));
      expect(movement).toMatchObject({ kind: "ADJUSTMENT", quantity: -2, valueMinor: -2_000n });
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 3n, totalValueMinor: 3_000n });
    });

    it("refuses after a receipt", async () => {
      const itemId = await newPart("Courroie 843");
      await receive(itemId, 4, 2_000);
      const payload = await submit(technician, itemId, 3);
      await receive(itemId, 2, 2_000);
      const before = (await movementsOf(itemId)).length;
      const decision = approval(payload.countId);
      const refused = await api.send(admin.token, "approve-stock-count", decision, { expectedVersion: 1 });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_STALE" } });
      await expectNothingWritten(itemId, decision, before);
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 6n });
    });

    it("refuses when the moves net to zero: the quantity is back but the shelf was touched", async () => {
      const itemId = await newPart("Joint 843");
      await receive(itemId, 5, 1_000);
      const payload = await submit(technician, itemId, 4);
      await issueOne(itemId);
      await receive(itemId, 1, 1_000);
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 5n });
      expect((await listed(itemId))[0]).toMatchObject({ systemQuantity: 5, onHandQuantity: 5, stale: true });
      const refused = await api.send(admin.token, "approve-stock-count", approval(payload.countId), { expectedVersion: 1 });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_STALE" } });
    });

    it("two waiting counts on one store: approving one makes the other stale", async () => {
      const itemId = await newPart("Ampoule 843");
      await receive(itemId, 9, 1_000);
      const first = await submit(technician, itemId, 8);
      const second = await submit(admin, itemId, 7);
      await api.ok(secondAdmin.token, "approve-stock-count", approval(first.countId), { expectedVersion: 1 });
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 8n });
      const refused = await api.send(secondAdmin.token, "approve-stock-count", approval(second.countId), { expectedVersion: 1 });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_STALE" } });
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 8n });
      const rows = await listed(itemId);
      expect(rows.find((row) => row.id === first.countId)).toMatchObject({ status: "APPROVED", stale: false });
      expect(rows.find((row) => row.id === second.countId)).toMatchObject({ status: "SUBMITTED", stale: true });
    });

    it("the stale filter lists what the flag says, page by page", async () => {
      const itemId = await newPart("Durite 843");
      await receive(itemId, 9, 1_000);
      const rejected = await submit(technician, itemId, 8);
      await api.ok(admin.token, "reject-stock-count", { countId: rejected.countId, reason: "Recompter" }, { expectedVersion: 1 });
      const unrecorded = await submit(technician, itemId, 7);
      await ctx.db.update(stockCounts).set({ bucketRowVersion: null }).where(eq(stockCounts.id, unrecorded.countId));
      const outdated = await submit(technician, itemId, 6);
      await issueOne(itemId);
      const first = await submit(technician, itemId, 5);
      const second = await submit(technician, itemId, 4);

      const shown = async (query: string) => {
        const reply = await api.get(admin.token, `/v1/stock/counts?itemId=${itemId}&${query}`);
        expect(reply.status).toBe(200);
        return reply.body as StockCountListResponse;
      };
      const ids = async (query: string) => (await shown(query)).items.map((row) => row.id);
      expect(await ids("status=SUBMITTED&stale=true")).toEqual([outdated.countId, unrecorded.countId]);
      expect(await ids("status=SUBMITTED&stale=false")).toEqual([second.countId, first.countId]);
      expect(await ids("status=SUBMITTED")).toHaveLength(4);
      expect(await ids("stale=false")).toEqual([second.countId, first.countId, rejected.countId]);
      expect(await ids("status=REJECTED&stale=true")).toEqual([]);
      for (const row of await listed(itemId)) {
        expect((await ids(`stale=${row.stale}`)).includes(row.id), row.id).toBe(true);
      }
      const page = await shown("status=SUBMITTED&stale=false&limit=1");
      expect(page.items.map((row) => row.id)).toEqual([second.countId]);
      expect(await ids(`status=SUBMITTED&stale=false&limit=1&cursor=${page.nextCursor}`)).toEqual([first.countId]);
      expect((await api.get(admin.token, "/v1/stock/counts?stale=maybe")).status).toBe(400);
    });

    it("an approval racing an issue: either order is legal and the balance equals its movements", async () => {
      const itemId = await newPart("Bougie 843");
      await receive(itemId, 9, 1_000);
      const payload = await submit(technician, itemId, 7);
      const decision = approval(payload.countId);
      const [approved] = await Promise.all([
        api.send(admin.token, "approve-stock-count", decision, { expectedVersion: 1 }),
        issueOne(itemId),
      ]);
      const store = await bucket(itemId);
      const total = (await movementsOf(itemId)).reduce((sum, row) => sum + BigInt(row.quantity), 0n);
      expect(store?.qtyOnHand).toBe(total);
      if (approved.status === 200) {
        // The approval locked first: the store went to 7, then the issue took 1.
        expect(store).toMatchObject({ qtyOnHand: 6n });
        expect(await countRow(payload.countId)).toMatchObject({ status: "APPROVED" });
      } else {
        expect(approved.status).toBe(409);
        expect(approved.body).toMatchObject({ error: { code: "STOCK_COUNT_STALE" } });
        expect(store).toMatchObject({ qtyOnHand: 8n });
        expect(await countRow(payload.countId)).toMatchObject({ status: "SUBMITTED" });
      }
    });

    it("an exact retry of a successful approval replays it, even after later moves; a refused retry is refused again", async () => {
      const itemId = await newPart("Rondelle 843");
      await receive(itemId, 9, 1_000);
      const payload = await submit(technician, itemId, 7);
      const decision = approval(payload.countId);
      const envelope = { commandId: randomUUID(), idempotencyKey: `test-${randomUUID()}`, expectedVersion: 1 };
      const first = await api.send(admin.token, "approve-stock-count", decision, envelope);
      expect(first.status).toBe(200);
      await issueOne(itemId); // 6
      const replay = await api.send(admin.token, "approve-stock-count", decision, envelope);
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ recordId: payload.countId, recordStatus: "APPROVED", idempotentReplay: true });
      const adjustments = (await movementsOf(itemId)).filter((row) => row.kind === "ADJUSTMENT");
      expect(adjustments).toHaveLength(1);
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 6n });

      const stale = await submit(technician, itemId, 5);
      await issueOne(itemId); // 5
      const staleDecision = approval(stale.countId);
      const staleEnvelope = { commandId: randomUUID(), idempotencyKey: `test-${randomUUID()}`, expectedVersion: 1 };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const refused = await api.send(admin.token, "approve-stock-count", staleDecision, staleEnvelope);
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_STALE" } });
      }
      expect(await countRow(stale.countId)).toMatchObject({ status: "SUBMITTED" });
    });

    it("a count with no recorded version (made before 0060) is refused and can be rejected", async () => {
      const itemId = await newPart("Rétroviseur 843");
      await receive(itemId, 4, 1_000);
      const payload = await submit(technician, itemId, 3);
      await ctx.db.update(stockCounts).set({ bucketRowVersion: null }).where(eq(stockCounts.id, payload.countId));
      expect((await listed(itemId))[0]).toMatchObject({ systemQuantity: 4, onHandQuantity: 4, stale: true });
      const refused = await api.send(admin.token, "approve-stock-count", approval(payload.countId), { expectedVersion: 1 });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ error: { code: "STOCK_COUNT_STALE", metadata: { versionRecorded: false } } });
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 4n });
      await api.ok(admin.token, "reject-stock-count", { countId: payload.countId, reason: "Ancien comptage" }, { expectedVersion: 1 });
      expect(await countRow(payload.countId)).toMatchObject({ status: "REJECTED" });
    });
  });

  describe("v2: the count names the quantity its form showed", () => {
    it("is refused when the store holds another one by then, with what it holds now, and writes nothing", async () => {
      const itemId = await newPart("Filtre à huile v2");
      await receive(itemId, 9, 1_000);
      // The form showed 9; two units come in before the count is sent.
      await receive(itemId, 2, 1_000);
      const payload = count(itemId, 9, { shownQuantity: 9 });
      const refused = await api.send(technician.token, "count-stock", payload, {}, 2);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        error: { code: "STOCK_COUNT_STALE", metadata: { systemQuantity: 9, onHandQuantity: 11 } },
      });
      expect(await countRow(payload.countId)).toBeUndefined();
      expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 11n });

      // Counted again against 11, under the same count: nothing was written before.
      const again = { ...payload, shownQuantity: 11, reasonCode: "LOST" };
      const reply = await api.send(technician.token, "count-stock", again, {}, 2);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(await countRow(payload.countId)).toMatchObject({ status: "SUBMITTED", systemQuantity: 11, countedQuantity: 9 });
    });

    it("keeps v1's rules, and reads a store that owes units", async () => {
      const itemId = await newPart("Joint v2");
      await api.ok(technician.token, "issue-stock", {
        movementId: randomUUID(), entryId: randomUUID(), itemId, assetId, quantity: 3, economicDate: today,
      });
      const noReason = await api.send(technician.token, "count-stock", count(itemId, 2, { shownQuantity: -3 }), {}, 2);
      expect(noReason.body).toMatchObject({ error: { code: "STOCK_COUNT_REASON_REQUIRED", metadata: { systemQuantity: -3 } } });
      const reply = await api.send(technician.token, "count-stock", count(itemId, 2, { shownQuantity: -3, reasonCode: "FOUND" }), {}, 2);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    });

    it("leaves v1 as shipped: the quantity counted against is the server's, and v1 refuses the new field", async () => {
      const itemId = await newPart("Bougie v1");
      await receive(itemId, 4, 1_000);
      expect(await api.ok(technician.token, "count-stock", count(itemId, 4))).toMatchObject({ recordStatus: "APPROVED" });
      expect((await api.send(technician.token, "count-stock", count(itemId, 4, { shownQuantity: 4 }))).status).toBe(400);
    });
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

    // A link names one count: it is found however far down the list it is, and nowhere the reader may not look.
    const named = (token: string) => api.get(token, `/v1/stock/counts?countId=${ids[0]}&limit=1`);
    expect(((await named(admin.token)).body as StockCountListResponse).items.map((row) => row.id)).toEqual([ids[0]]);
    const elsewhere = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [randomUUID()] });
    expect(((await named(elsewhere.token)).body as StockCountListResponse).items).toEqual([]);
    expect((await api.get(admin.token, "/v1/stock/counts?countId=first")).status).toBe(400);
  });
});
