import { randomUUID } from "node:crypto";
import type { StockLedgerResponse, StockMovementDetail, StockMovementListResponse, StockSummary } from "@routiq/contracts";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, categories, financialPostings, stockBuckets, stockMovements } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * Opening stock (docs/specs/stock.md, owner decision 2026-12-15 on Proposed
 * 4): record-opening-stock puts parts already on the shelf into the branch's
 * store at a price, with no entry in Money. A later issue moves their cost to
 * the vehicle at the average, and company totals do not change.
 */
describe("record-opening-stock", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let admin: Actor;
  let technician: Actor;
  let finance: Actor;
  let cashier: Actor;
  let driver: Actor;
  let assetId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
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

  function opening(itemId: string, overrides: Record<string, unknown> = {}) {
    return {
      movementId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity: 10,
      unitPriceMinor: 5_000,
      economicDate: today,
      ...overrides,
    };
  }

  async function bucket(itemId: string) {
    const [row] = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId));
    return row;
  }

  async function movements(itemId: string) {
    return ctx.db.select().from(stockMovements).where(eq(stockMovements.itemId, itemId));
  }

  /** Every entry and posting the workspace holds in Money. */
  async function money() {
    const [row] = (
      await ctx.db.execute(sql`
        select
          (select count(*)::int from financial_entries where workspace_id = ${workspaceId}) as entries,
          (select coalesce(sum(amount_minor), 0)::bigint from financial_postings where workspace_id = ${workspaceId}) as postings
      `)
    ).rows as [{ entries: number; postings: string }];
    return { entries: row.entries, postings: BigInt(row.postings) };
  }

  async function expectBucketIsSumOfMovements(itemId: string) {
    const rows = await movements(itemId);
    const held = await bucket(itemId);
    expect(held?.qtyOnHand).toBe(rows.reduce((sum, row) => sum + BigInt(row.quantity), 0n));
    expect(held?.totalValueMinor).toBe(rows.reduce((sum, row) => sum + row.valueMinor, 0n));
  }

  it("raises the balance and the store value by 10 × 5 000 with no entry in Money", async () => {
    const itemId = await newPart("Filtre à huile");
    const before = await money();
    const payload = opening(itemId, { note: " Shelf B " });
    const reply = await api.send(admin.token, "record-opening-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({ recordId: payload.movementId, recordStatus: "RECEIVED" });

    const [movement] = await movements(itemId);
    expect(movement).toMatchObject({
      id: payload.movementId,
      kind: "RECEIPT",
      quantity: 10,
      valueMinor: 50_000n,
      reasonCode: "OPENING_STOCK",
      reasonText: "Shelf B",
      financialEntryId: null,
      supplierName: null,
      flags: [],
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 10n, totalValueMinor: 50_000n, lastUnitCostMinor: 5_000n });
    expect(await money()).toEqual(before);

    const summary = (await api.get(director.token, "/v1/stock/summary")).body as StockSummary;
    expect(summary.storeValueMinor).toBe(50_000);

    const [event] = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, payload.movementId));
    expect(event?.eventType).toBe("stock_movement.opening_recorded");
    await expectBucketIsSumOfMovements(itemId);
  });

  it("issues opening parts at the store's average onto the vehicle and leaves company totals unchanged", async () => {
    const itemId = await newPart("Plaquettes de frein");
    await api.ok(director.token, "record-opening-stock", opening(itemId, { quantity: 3, unitPriceMinor: 1_000 }));
    await api.ok(director.token, "record-opening-stock", opening(itemId, { quantity: 4, unitPriceMinor: 2_500 }));
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 7n, totalValueMinor: 13_000n });
    const before = await money();

    const issue = { movementId: randomUUID(), entryId: randomUUID(), itemId, quantity: 2, economicDate: today, assetId };
    await api.ok(technician.token, "issue-stock", issue);

    // roundHalfEven(13 000 × 2 / 7) = 3 714.
    const postings = await ctx.db
      .select({ amountMinor: financialPostings.amountMinor, assetId: financialPostings.assetId, category: categories.code })
      .from(financialPostings)
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(eq(financialPostings.financialEntryId, issue.entryId))
      .orderBy(financialPostings.lineNo);
    expect(postings).toEqual([
      { amountMinor: 3_714n, assetId, category: "PARTS" },
      { amountMinor: -3_714n, assetId: null, category: "STOCK_PURCHASE" },
    ]);
    const after = await money();
    expect(after.postings).toBe(before.postings);
    // The allocation entry is the only new entry, and it is worth 0.
    expect(after.entries).toBe(before.entries + 1);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 5n, totalValueMinor: 9_286n });
    await expectBucketIsSumOfMovements(itemId);
  });

  it("is reversed by reverse-stock-receipt at its own value, with no entry to reverse", async () => {
    const itemId = await newPart("Courroie");
    const cheap = opening(itemId, { quantity: 10, unitPriceMinor: 1_000 });
    const dear = opening(itemId, { quantity: 10, unitPriceMinor: 5_000 });
    await api.ok(director.token, "record-opening-stock", cheap);
    await api.ok(director.token, "record-opening-stock", dear);
    const before = await money();

    const undo = {
      receiptMovementId: dear.movementId,
      reversalMovementId: randomUUID(),
      reversalEntryId: randomUUID(),
      reasonCode: "WRONG_DETAILS",
    };
    expect((await api.send(technician.token, "reverse-stock-receipt", undo)).status).toBe(403);
    const reply = await api.send(admin.token, "reverse-stock-receipt", undo);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({ recordId: undo.reversalMovementId, recordStatus: "REVERSED", children: [] });

    const back = (await movements(itemId)).find((row) => row.id === undo.reversalMovementId);
    expect(back).toMatchObject({
      kind: "RECEIPT_REVERSAL",
      quantity: -10,
      valueMinor: -50_000n,
      reversesMovementId: dear.movementId,
      financialEntryId: null,
      reasonCode: "WRONG_DETAILS",
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 10n, totalValueMinor: 10_000n });
    expect(await money()).toEqual(before);

    const again = await api.send(director.token, "reverse-stock-receipt", { ...undo, reversalMovementId: randomUUID() });
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe("STOCK_RECEIPT_ALREADY_REVERSED");

    // Both rows read as opening stock; the reversal is still a reversal.
    const history = (await api.get(director.token, `/v1/inventory-items/${itemId}/movements`)).body as StockMovementListResponse;
    const reversal = history.items.find((row) => row.id === undo.reversalMovementId);
    expect(reversal).toMatchObject({ kind: "RECEIPT_REVERSAL", opening: true, reversesMovementId: dear.movementId });
    expect(history.items.find((row) => row.id === dear.movementId)).toMatchObject({
      opening: true,
      reversedByMovementId: undo.reversalMovementId,
    });
    await expectBucketIsSumOfMovements(itemId);
  });

  it("refuses the Technicien, Finance, the Caissier and the Chauffeur", async () => {
    const itemId = await newPart("Joint de culasse");
    for (const [role, actor] of [
      ["TECHNICIAN", technician],
      ["FINANCE", finance],
      ["CASHIER", cashier],
      ["DRIVER", driver],
    ] as const) {
      const reply = await api.send(actor.token, "record-opening-stock", opening(itemId));
      expect(reply.status, role).toBe(403);
      expect(reply.body.error?.code, role).toBe("ROLE_FORBIDDEN");
    }
    expect(await movements(itemId)).toHaveLength(0);
    // Direction may.
    await api.ok(director.token, "record-opening-stock", opening(itemId));
    expect(await movements(itemId)).toHaveLength(1);
  });

  it("refuses an unknown part, a price of 0 and a supplier field", async () => {
    const itemId = await newPart("Rotule");
    const unknown = await api.send(admin.token, "record-opening-stock", opening(randomUUID()));
    expect(unknown.status).toBe(422);
    expect(unknown.body.error?.code).toBe("REFERENCE_NOT_FOUND");
    const free = await api.send(admin.token, "record-opening-stock", opening(itemId, { unitPriceMinor: 0 }));
    expect(free.status).toBe(400);
    expect(free.body.error?.code).toBe("VALIDATION_FAILED");
    const supplier = await api.send(admin.token, "record-opening-stock", opening(itemId, { supplierName: "Akwa" }));
    expect(supplier.status).toBe(400);
    expect(await movements(itemId)).toHaveLength(0);
  });

  it("shows the opening as opening stock with its price to value roles, and with no price to the Technicien", async () => {
    const itemId = await newPart("Ampoule H4");
    const payload = opening(itemId, { quantity: 6, unitPriceMinor: 1_500, note: "Rayon C" });
    await api.ok(admin.token, "record-opening-stock", payload);

    const byDirector = (await api.get(director.token, `/v1/inventory-items/${itemId}/movements`)).body as StockMovementListResponse;
    expect(byDirector.items).toEqual([
      expect.objectContaining({
        id: payload.movementId,
        kind: "RECEIPT",
        opening: true,
        quantity: 6,
        unitPriceMinor: 1_500,
        valueMinor: 9_000,
        supplierName: null,
      }),
    ]);

    const byTechnician = (await api.get(technician.token, `/v1/inventory-items/${itemId}/movements`))
      .body as StockMovementListResponse;
    expect(byTechnician.items).toEqual([
      expect.objectContaining({ opening: true, quantity: 6, unitPriceMinor: null, valueMinor: null, supplierName: null }),
    ]);

    const ledger = (await api.get(technician.token, `/v1/stock/movements?itemId=${itemId}`)).body as StockLedgerResponse;
    expect(ledger.valueShown).toBe(false);
    expect(ledger.items).toEqual([
      expect.objectContaining({ opening: true, quantity: 6, unitPriceMinor: null, valueMinor: null }),
    ]);

    const detail = (await api.get(director.token, `/v1/stock/movements/${payload.movementId}`)).body as StockMovementDetail;
    expect(detail).toMatchObject({
      opening: true,
      reasonCode: "OPENING_STOCK",
      reasonText: "Rayon C",
      entry: null,
      supplierName: null,
      unitPriceMinor: 1_500,
      valueMinor: 9_000,
    });
    const technicianDetail = (await api.get(technician.token, `/v1/stock/movements/${payload.movementId}`))
      .body as StockMovementDetail;
    expect(technicianDetail).toMatchObject({ opening: true, unitPriceMinor: null, valueMinor: null, entry: null });

    // An ordinary receipt does not read as opening stock.
    const receipt = { movementId: randomUUID(), entryId: randomUUID() };
    await api.ok(director.token, "receive-stock", {
      ...receipt,
      itemId,
      branchCode: "DLA",
      quantity: 1,
      unitPriceMinor: 1_500,
      economicDate: today,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    });
    const both = (await api.get(director.token, `/v1/inventory-items/${itemId}/movements`)).body as StockMovementListResponse;
    expect(both.items.find((row) => row.id === receipt.movementId)?.opening).toBe(false);
  });

  it("replays an exact retry as the same opening receipt, and refuses the same key with another payload", async () => {
    const itemId = await newPart("Filtre à gasoil");
    const payload = opening(itemId);
    const envelope = { commandId: randomUUID(), idempotencyKey: `opening-${randomUUID()}` };
    const first = await api.send(admin.token, "record-opening-stock", payload, envelope);
    const second = await api.send(admin.token, "record-opening-stock", payload, envelope);
    expect(second.status).toBe(200);
    expect(second.body.recordId).toBe(first.body.recordId);
    expect(second.body.idempotentReplay).toBe(true);
    expect(await movements(itemId)).toHaveLength(1);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 10n, totalValueMinor: 50_000n });

    const reused = await api.send(admin.token, "record-opening-stock", { ...payload, quantity: 11 }, envelope);
    expect(reused.status).toBe(409);
    expect(reused.body.error?.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("is refused by the ledger when an opening receipt names a supplier or an invoice", async () => {
    // stock_movements_opening_ck (migration 0059): the mark cannot sit on a receipt with an invoice.
    const itemId = await newPart("Silentbloc");
    const ordinary = { movementId: randomUUID(), entryId: randomUUID() };
    await api.ok(director.token, "receive-stock", {
      ...ordinary,
      itemId,
      branchCode: "DLA",
      quantity: 1,
      unitPriceMinor: 1_000,
      economicDate: today,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    });
    const [row] = await movements(itemId);
    if (row === undefined) throw new Error("no receipt");
    const refused = await ctx.db
      .execute(sql`
        insert into stock_movements (id, workspace_id, movement_number, kind, item_id, location_id, quantity, value_minor,
          economic_date, financial_entry_id, supplier_name, reason_code, created_by_command_id)
        values (${randomUUID()}, ${workspaceId}, 999999, 'RECEIPT', ${itemId}, ${row.locationId}, 1, 1000,
          ${today}, ${ordinary.entryId}, 'Garage Akwa', 'OPENING_STOCK', ${row.createdByCommandId})
      `)
      .then(
        () => null,
        (error: unknown) => error,
      );
    const cause = (refused as { cause?: { constraint?: string } } | null)?.cause;
    expect(cause?.constraint ?? String(refused)).toMatch(/stock_movements_opening_ck/);
  });
});
