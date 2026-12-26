import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditEvents,
  branches,
  categories,
  financialEntries,
  financialPostings,
  inventoryItems,
  parties,
  stockBuckets,
  stockLocations,
  stockMovements,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * Slice 3 of the Stock spec (#757): receive-stock writes a RECEIPT, the
 * bucket and the supplier invoice in Money under record-expense's band;
 * reverse-stock-receipt takes a receipt back once, at its own value, and its
 * invoice with it. The bucket always equals the sum of its movements.
 */
describe("receive-stock and reverse-stock-receipt", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let branchId: string;
  let director: Actor;
  let admin: Actor;
  let technician: Actor;
  let finance: Actor;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    branchId = seeded.branch.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function newPart(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  function receipt(itemId: string, overrides: Record<string, unknown> = {}) {
    return {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity: 10,
      unitPriceMinor: 5_000,
      economicDate: today,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
      ...overrides,
    };
  }

  function reversal(receiptMovementId: string, overrides: Record<string, unknown> = {}) {
    return {
      receiptMovementId,
      reversalMovementId: randomUUID(),
      reversalEntryId: randomUUID(),
      reasonCode: "ENTERED_TWICE",
      ...overrides,
    };
  }

  async function movements(itemId: string) {
    return ctx.db.select().from(stockMovements).where(eq(stockMovements.itemId, itemId));
  }

  async function bucket(itemId: string) {
    const [row] = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId));
    return row;
  }

  async function entry(id: string) {
    const [row] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, id));
    return row;
  }

  /** The cache equals the ledger: the bucket is the sum of the part's movements. */
  async function expectBucketIsSumOfMovements(itemId: string) {
    const rows = await movements(itemId);
    const held = await bucket(itemId);
    expect(held?.qtyOnHand).toBe(rows.reduce((sum, row) => sum + BigInt(row.quantity), 0n));
    expect(held?.totalValueMinor).toBe(rows.reduce((sum, row) => sum + row.valueMinor, 0n));
  }

  it("lets a technician receive 10 parts at 5 000: a RECEIPT, the bucket, and a posted invoice in Money", async () => {
    const itemId = await newPart("Filtre à huile");
    const payload = receipt(itemId, { warrantyStartDate: today, warrantyEndDate: "2027-12-31", warrantyKmLimit: 20_000 });
    const reply = await api.send(technician.token, "receive-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({
      recordId: payload.movementId,
      recordStatus: "RECEIVED",
      children: [{ entityType: "financial_entry", id: payload.entryId, status: "POSTED" }],
    });

    const [movement] = await movements(itemId);
    const [store] = await ctx.db.select().from(stockLocations).where(eq(stockLocations.branchId, branchId));
    expect(movement).toMatchObject({
      id: payload.movementId,
      kind: "RECEIPT",
      quantity: 10,
      valueMinor: 50_000n,
      currency: "XAF",
      economicDate: today,
      flags: [],
      financialEntryId: payload.entryId,
      supplierName: "Garage Akwa",
      warrantyStartDate: today,
      warrantyEndDate: "2027-12-31",
      warrantyKmLimit: 20_000,
      locationId: store?.id,
      movementNumber: expect.any(Number),
    });
    expect(store?.name).toBe("Magasin principal");
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 10n, totalValueMinor: 50_000n, lastUnitCostMinor: 5_000n });

    const invoice = await entry(payload.entryId);
    const [category] = await ctx.db
      .select()
      .from(categories)
      .where(and(eq(categories.workspaceId, workspaceId), eq(categories.code, "STOCK_PURCHASE")));
    expect(invoice).toMatchObject({
      direction: "EXPENSE",
      status: "POSTED",
      amountMinor: 50_000n,
      categoryId: category?.id,
      branchId,
      counterpartyName: "Garage Akwa",
      description: "Filtre à huile × 10",
      paymentMethod: "CASH",
      createdByCommandId: reply.body.commandId,
    });
    expect(category?.labelFr).toBe("Achats pour le magasin");
    const postings = await ctx.db.select().from(financialPostings).where(eq(financialPostings.financialEntryId, payload.entryId));
    expect(postings.map((posting) => [posting.amountMinor, posting.assetId])).toEqual([[50_000n, null]]);

    const [event] = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, payload.movementId));
    expect(event?.eventType).toBe("stock_movement.received");
    await expectBucketIsSumOfMovements(itemId);
  });

  it("stocks the parts but leaves the invoice waiting in Money above the technician's band", async () => {
    const itemId = await newPart("Plaquettes de frein");
    // 30 × 5 000 = 150 000, above record-expense's 100 000 band for the workshop.
    const payload = receipt(itemId, { quantity: 30 });
    const reply = await api.send(technician.token, "receive-stock", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body.children).toEqual([
      expect.objectContaining({ id: payload.entryId, status: "SUBMITTED" }),
    ]);
    expect((await entry(payload.entryId))?.status).toBe("SUBMITTED");
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 30n, totalValueMinor: 150_000n });

    // Direction posts at any amount.
    const directorPayload = receipt(itemId, { quantity: 30 });
    await api.ok(director.token, "receive-stock", directorPayload);
    expect((await entry(directorPayload.entryId))?.status).toBe("POSTED");
    await expectBucketIsSumOfMovements(itemId);
  });

  describe("v2: the supplier is picked from the list (#754)", () => {
    async function newSupplier(displayName: string, token = technician.token): Promise<string> {
      const supplierId = randomUUID();
      await api.ok(token, "register-supplier", { supplierId, displayName, kind: "PARTS_SELLER" });
      return supplierId;
    }

    function picked(itemId: string, supplierId: string, overrides: Record<string, unknown> = {}) {
      const { supplierName: _typed, ...facts } = receipt(itemId, overrides);
      return { ...facts, supplierId };
    }

    const receive = (payload: Record<string, unknown>, envelope: Record<string, unknown> = {}) =>
      api.send(technician.token, "receive-stock", payload, envelope, 2);

    it("writes the supplier and its name at that moment on the movement and the invoice, whatever it is called later", async () => {
      const itemId = await newPart("Filtre fournisseur choisi");
      const supplierId = await newSupplier("Auto Pièces Akwa");
      const payload = picked(itemId, supplierId);
      const reply = await receive(payload);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);

      await api.ok(
        director.token,
        "update-supplier",
        { supplierId, displayName: "Akwa Pièces SARL" },
        { expectedVersion: 1 },
      );
      const [movement] = await movements(itemId);
      expect(movement).toMatchObject({ partyId: supplierId, supplierName: "Auto Pièces Akwa", valueMinor: 50_000n });
      expect(await entry(payload.entryId)).toMatchObject({
        partyId: supplierId,
        counterpartyName: "Auto Pièces Akwa",
        amountMinor: 50_000n,
      });
      const [event] = await ctx.db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.entityId, payload.movementId), eq(auditEvents.eventType, "stock_movement.received")));
      expect(event?.afterState).toMatchObject({ partyId: supplierId, supplierName: "Auto Pièces Akwa" });
      await expectBucketIsSumOfMovements(itemId);
    });

    it("keeps v1 as shipped: the typed name, matched to no supplier even when one has that name", async () => {
      const itemId = await newPart("Filtre fournisseur saisi");
      await newSupplier("Garage Akwa");
      const payload = receipt(itemId);
      await api.ok(technician.token, "receive-stock", payload);
      expect((await movements(itemId))[0]).toMatchObject({ partyId: null, supplierName: "Garage Akwa" });
      expect(await entry(payload.entryId)).toMatchObject({ partyId: null, counterpartyName: "Garage Akwa" });

      const mixed = await api.send(technician.token, "receive-stock", { ...receipt(itemId), supplierId: randomUUID() });
      expect(mixed.body.error?.code).toBe("VALIDATION_FAILED");
    });

    it("refuses a deactivated, unknown, foreign or non-supplier party, and writes nothing", async () => {
      const itemId = await newPart("Filtre fournisseur refusé");
      const inactive = await newSupplier("Pièces Fermées");
      await api.ok(director.token, "update-supplier", { supplierId: inactive, active: false }, { expectedVersion: 1 });

      const other = await seedWorkspace(ctx.db);
      const otherDirector = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DIRECTOR" });
      const foreign = await newSupplier("Pièces Ailleurs", otherDirector.token);

      const [template] = await ctx.db.select().from(parties).where(eq(parties.id, inactive));
      const notASupplier = randomUUID();
      await ctx.db.insert(parties).values({
        ...template!,
        id: notASupplier,
        displayName: "Un client",
        normalizedName: "un client",
        supplierKind: null,
        active: true,
      });

      for (const supplierId of [inactive, randomUUID(), foreign, notASupplier]) {
        const payload = picked(itemId, supplierId);
        const reply = await receive(payload);
        expect(reply.status).toBe(422);
        expect(reply.body.error).toMatchObject({
          code: "REFERENCE_NOT_FOUND",
          metadata: { referenceType: "supplier", referenceId: supplierId },
        });
        expect(await entry(payload.entryId)).toBeUndefined();
      }
      expect(await movements(itemId)).toHaveLength(0);
      expect(await bucket(itemId)).toBeUndefined();
    });

    it("carries the supplier onto the reversal of the receipt and of its invoice", async () => {
      const itemId = await newPart("Filtre fournisseur annulé");
      const supplierId = await newSupplier("Pièces Bonabéri");
      const payload = picked(itemId, supplierId);
      await api.ok(technician.token, "receive-stock", payload, {}, 2);
      const undo = reversal(payload.movementId);
      await api.ok(admin.token, "reverse-stock-receipt", undo);
      const reversed = (await movements(itemId)).find((row) => row.id === undo.reversalMovementId);
      expect(reversed).toMatchObject({ partyId: supplierId, supplierName: "Pièces Bonabéri", quantity: -10 });
      expect(await entry(undo.reversalEntryId)).toMatchObject({ partyId: supplierId });
    });

    it("replays a supplier created offline and the receipt queued behind it, once each", async () => {
      const itemId = await newPart("Filtre hors ligne");
      const supplierId = randomUUID();
      const supplier = { supplierId, displayName: "Pièces Hors Ligne", kind: "PARTS_SELLER" };
      const payload = picked(itemId, supplierId);
      const supplierEnvelope = { commandId: randomUUID(), idempotencyKey: `queued-${randomUUID()}` };
      const receiptEnvelope = { commandId: randomUUID(), idempotencyKey: `queued-${randomUUID()}` };
      for (const replay of [false, true]) {
        const created = await api.send(technician.token, "register-supplier", supplier, supplierEnvelope);
        const received = await receive(payload, receiptEnvelope);
        expect(created.body).toMatchObject({ recordId: supplierId, idempotentReplay: replay });
        expect(received.body).toMatchObject({ recordId: payload.movementId, idempotentReplay: replay });
      }
      expect(await movements(itemId)).toHaveLength(1);
      expect((await bucket(itemId))?.qtyOnHand).toBe(10n);
    });

    it("cannot name another workspace's supplier, or a supplier without its name, at the database either", async () => {
      const itemId = await newPart("Filtre contraintes");
      const supplierId = await newSupplier("Pièces Contraintes");
      await api.ok(technician.token, "receive-stock", picked(itemId, supplierId), {}, 2);
      const [row] = await movements(itemId);
      const other = await seedWorkspace(ctx.db);
      const otherDirector = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DIRECTOR" });
      const foreign = await newSupplier("Pièces Étrangères", otherDirector.token);
      const copy = { ...row!, id: randomUUID(), movementNumber: row!.movementNumber + 100_000 };
      await expect(ctx.db.insert(stockMovements).values({ ...copy, partyId: foreign })).rejects.toMatchObject({
        cause: { constraint: "stock_movements_ws_party_fk" },
      });
      await expect(ctx.db.insert(stockMovements).values({ ...copy, supplierName: null })).rejects.toMatchObject({
        cause: { constraint: "stock_movements_party_named_ck" },
      });
    });
  });

  it("replays an exact retry as the same receipt, and refuses the same key with another payload", async () => {
    const itemId = await newPart("Courroie");
    const payload = receipt(itemId);
    const envelope = { commandId: randomUUID(), idempotencyKey: `receipt-${randomUUID()}` };
    const first = await api.send(technician.token, "receive-stock", payload, envelope);
    const second = await api.send(technician.token, "receive-stock", payload, envelope);
    expect(second.status).toBe(200);
    expect(second.body.recordId).toBe(first.body.recordId);
    expect(await movements(itemId)).toHaveLength(1);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 10n, totalValueMinor: 50_000n });
    const [{ count }] = (await ctx.db.execute(
      sql`select count(*)::int as count from financial_entries where id = ${payload.entryId}`,
    )).rows as [{ count: number }];
    expect(count).toBe(1);

    const reused = await api.send(technician.token, "receive-stock", { ...payload, quantity: 11 }, envelope);
    expect(reused.status).toBe(409);
    expect(reused.body.error?.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("averages two receipts as a ratio and keeps the bucket equal to the sum", async () => {
    const itemId = await newPart("Ampoule H4");
    await api.ok(technician.token, "receive-stock", receipt(itemId, { quantity: 3, unitPriceMinor: 1_000 }));
    await api.ok(technician.token, "receive-stock", receipt(itemId, { quantity: 4, unitPriceMinor: 2_500 }));
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 7n, totalValueMinor: 13_000n, lastUnitCostMinor: 1_857n });
    await expectBucketIsSumOfMovements(itemId);
  });

  it("refuses roles without Stock receipts, an unknown part, and a price of 0", async () => {
    const itemId = await newPart("Joint de culasse");
    const byFinance = await api.send(finance.token, "receive-stock", receipt(itemId));
    expect(byFinance.status).toBe(403);
    expect(byFinance.body.error?.code).toBe("ROLE_FORBIDDEN");

    const unknown = await api.send(technician.token, "receive-stock", receipt(randomUUID()));
    expect(unknown.status).toBe(422);
    expect(unknown.body.error?.code).toBe("REFERENCE_NOT_FOUND");

    const free = await api.send(technician.token, "receive-stock", receipt(itemId, { unitPriceMinor: 0 }));
    expect(free.status).toBe(400);
    expect(free.body.error?.code).toBe("VALIDATION_FAILED");
    expect(await movements(itemId)).toHaveLength(0);
  });

  it("refuses a member whose branches do not cover the receipt's branch, both ways", async () => {
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning();
    if (!yaounde) throw new Error("branch insert returned no row");
    const doualaTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [branchId] });
    const yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaounde.id] });
    const itemId = await newPart("Courroie d'alternateur");

    const intoYaounde = await api.send(doualaTechnician.token, "receive-stock", receipt(itemId, { branchCode: "YDE" }));
    expect(intoYaounde.status).toBe(403);
    expect(intoYaounde.body.error?.code).toBe("ROLE_FORBIDDEN");
    expect(await movements(itemId)).toHaveLength(0);

    const inDouala = receipt(itemId);
    await api.ok(doualaTechnician.token, "receive-stock", inDouala);
    const fromYaounde = await api.send(yaoundeAdmin.token, "reverse-stock-receipt", reversal(inDouala.movementId));
    expect(fromYaounde.status).toBe(403);
    expect(fromYaounde.body.error?.code).toBe("ROLE_FORBIDDEN");
    expect(await movements(itemId)).toHaveLength(1);
    await expectBucketIsSumOfMovements(itemId);
  });

  it("reverses a receipt at its own value, reverses its invoice, and keeps the original", async () => {
    const itemId = await newPart("Filtre à gasoil");
    const cheap = receipt(itemId, { quantity: 10, unitPriceMinor: 1_000 });
    const dear = receipt(itemId, { quantity: 10, unitPriceMinor: 5_000 });
    await api.ok(director.token, "receive-stock", cheap);
    await api.ok(director.token, "receive-stock", dear);

    const undo = reversal(dear.movementId);
    const technicianTry = await api.send(technician.token, "reverse-stock-receipt", undo);
    expect(technicianTry.status).toBe(403);

    const reply = await api.send(admin.token, "reverse-stock-receipt", undo);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({
      recordId: undo.reversalMovementId,
      recordStatus: "REVERSED",
      children: [{ entityType: "financial_entry", id: undo.reversalEntryId, status: "POSTED" }],
    });

    const rows = await movements(itemId);
    const original = rows.find((row) => row.id === dear.movementId);
    const back = rows.find((row) => row.id === undo.reversalMovementId);
    expect(original).toMatchObject({ kind: "RECEIPT", quantity: 10, valueMinor: 50_000n });
    expect(back).toMatchObject({
      kind: "RECEIPT_REVERSAL",
      quantity: -10,
      // The receipt's own 50 000, not the 30 000 average.
      valueMinor: -50_000n,
      reversesMovementId: dear.movementId,
      financialEntryId: undo.reversalEntryId,
      reasonCode: "ENTERED_TWICE",
      flags: [],
      economicDate: today,
    });
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 10n, totalValueMinor: 10_000n, lastUnitCostMinor: 1_000n });

    expect((await entry(dear.entryId))?.status).toBe("REVERSED");
    expect(await entry(undo.reversalEntryId)).toMatchObject({
      status: "POSTED",
      amountMinor: -50_000n,
      reversesEntryId: dear.entryId,
      reversalReasonCode: "ENTERED_TWICE",
    });
    await expectBucketIsSumOfMovements(itemId);
  });

  it("reverses a receipt at most once", async () => {
    const itemId = await newPart("Rotule");
    const payload = receipt(itemId);
    await api.ok(director.token, "receive-stock", payload);
    await api.ok(director.token, "reverse-stock-receipt", reversal(payload.movementId));
    const again = await api.send(director.token, "reverse-stock-receipt", reversal(payload.movementId));
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe("STOCK_RECEIPT_ALREADY_REVERSED");

    const [first] = (await movements(itemId)).filter((row) => row.kind === "RECEIPT_REVERSAL");
    const ofReversal = await api.send(director.token, "reverse-stock-receipt", reversal(first!.id));
    expect(ofReversal.status).toBe(409);
    expect(ofReversal.body.error?.code).toBe("INVALID_STATE_TRANSITION");
    await expectBucketIsSumOfMovements(itemId);
  });

  it("flags NEGATIVE_BALANCE when the reversal takes the balance below zero", async () => {
    const itemId = await newPart("Balai d'essuie-glace");
    const payload = receipt(itemId);
    await api.ok(director.token, "receive-stock", payload);
    // Parts already issued: no issue command yet (slice 4), so the bucket is
    // drawn down here the way an issue would leave it.
    await ctx.db
      .update(stockBuckets)
      .set({ qtyOnHand: 6n, totalValueMinor: 30_000n })
      .where(eq(stockBuckets.itemId, itemId));
    const undo = reversal(payload.movementId);
    const reply = await api.ok(director.token, "reverse-stock-receipt", undo);
    expect(reply.warnings).toEqual(["STOCK_NEGATIVE_BALANCE"]);
    const [back] = (await movements(itemId)).filter((row) => row.id === undo.reversalMovementId);
    expect(back?.flags).toEqual(["NEGATIVE_BALANCE"]);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: -4n, totalValueMinor: -20_000n });
  });

  it("refuses to reverse while the invoice waits, and reverses only the stock once Money rejected it", async () => {
    const itemId = await newPart("Radiateur");
    const payload = receipt(itemId, { quantity: 30 });
    await api.ok(technician.token, "receive-stock", payload);
    const pending = await api.send(director.token, "reverse-stock-receipt", reversal(payload.movementId));
    expect(pending.status).toBe(409);
    expect(pending.body.error?.code).toBe("STOCK_RECEIPT_EXPENSE_PENDING");

    await api.ok(director.token, "reject-entry", { entryId: payload.entryId, reason: "Wrong supplier" }, { expectedVersion: 1 });
    // Rejecting the invoice leaves the receipt (docs/specs/stock.md).
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 30n });

    const undo = reversal(payload.movementId);
    const reply = await api.send(director.token, "reverse-stock-receipt", undo);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body.children).toEqual([]);
    expect(await entry(undo.reversalEntryId)).toBeUndefined();
    const [back] = (await movements(itemId)).filter((row) => row.id === undo.reversalMovementId);
    expect(back?.financialEntryId).toBeNull();
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 0n, totalValueMinor: 0n });
  });

  it("gives routiq_app no UPDATE or DELETE on the ledger", async () => {
    const [grants] = (await ctx.db.execute(sql`
      select has_table_privilege('routiq_app', 'stock_movements', 'UPDATE') as can_update,
             has_table_privilege('routiq_app', 'stock_movements', 'DELETE') as can_delete,
             has_table_privilege('routiq_app', 'stock_movements', 'INSERT') as can_insert
    `)).rows as [{ can_update: boolean; can_delete: boolean; can_insert: boolean }];
    expect(grants).toEqual({ can_update: false, can_delete: false, can_insert: true });
  });

  describe("update-inventory-item after receipts (#819 review)", () => {
    it("refuses a unit change once the part has a movement, and allows it before", async () => {
      const fresh = await newPart("Huile moteur");
      const [before] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.id, fresh));
      const edit = (unit: string, version: number) =>
        api.send(
          director.token,
          "update-inventory-item",
          { itemId: fresh, name: "Huile moteur", unit, categoryCode: null, minimumQuantity: null, active: true },
          { expectedVersion: version },
        );
      expect((await edit("LITRE", before!.rowVersion)).status).toBe(200);

      await api.ok(technician.token, "receive-stock", receipt(fresh, { quantity: 20, unitPriceMinor: 3_000 }));
      const refused = await edit("KG", before!.rowVersion + 1);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toEqual({
        code: "INVALID_STATE_TRANSITION",
        metadata: { field: "unit", reason: "HAS_MOVEMENTS" },
      });
      // Other fields still change; the unit stays.
      expect((await edit("LITRE", before!.rowVersion + 1)).status).toBe(200);
    });

    it("lets a part keep a category that was deactivated since, and refuses giving it to another", async () => {
      const categoryId = randomUUID();
      await api.ok(director.token, "create-category", {
        id: categoryId,
        kind: "PART_CATEGORY",
        code: "OLD_GROUP",
        labelFr: "Ancien groupe",
        labelEn: "Old group",
      });
      const keeps = randomUUID();
      await api.ok(director.token, "create-inventory-item", { id: keeps, name: "Silent-bloc", unit: "PIECE", categoryCode: "OLD_GROUP" });
      const other = await newPart("Cardan");
      await api.ok(director.token, "deactivate-category", { categoryId }, { expectedVersion: 1 });

      const deactivatePart = await api.send(
        director.token,
        "update-inventory-item",
        { itemId: keeps, name: "Silent-bloc", unit: "PIECE", categoryCode: "OLD_GROUP", minimumQuantity: null, active: false },
        { expectedVersion: 1 },
      );
      expect(deactivatePart.status, JSON.stringify(deactivatePart.body)).toBe(200);

      const moveIn = await api.send(
        director.token,
        "update-inventory-item",
        { itemId: other, name: "Cardan", unit: "PIECE", categoryCode: "OLD_GROUP", minimumQuantity: null, active: true },
        { expectedVersion: 1 },
      );
      expect(moveIn.status).toBe(422);
      expect(moveIn.body.error?.code).toBe("REFERENCE_NOT_FOUND");
    });
  });
});
