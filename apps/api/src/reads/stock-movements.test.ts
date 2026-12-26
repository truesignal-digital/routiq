import { randomUUID } from "node:crypto";
import type { StockMovementDetail, StockMovementListResponse } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { encodeKeysetCursor } from "./cursor.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * A part's receipts history and one receipt (#757): newest first, with date,
 * supplier, quantity, unit price, total and warranty end; a reversed receipt
 * keeps its row, marked; the gates are Stock's module, its roles and the
 * caller's branches.
 */
describe("stock movement reads", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let technician: Actor;
  let otherBranchTechnician: Actor;
  let driver: Actor;
  let itemId: string;
  let emptyItemId: string;
  const first = { movementId: randomUUID(), entryId: randomUUID() };
  const second = { movementId: randomUUID(), entryId: randomUUID() };
  const supplierId = randomUUID();
  const undo = { reversalMovementId: randomUUID(), reversalEntryId: randomUUID() };

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning();
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [seeded.branch.id] });
    otherBranchTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [yaounde!.id] });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);

    itemId = randomUUID();
    emptyItemId = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: itemId, name: "Filtre à huile", unit: "PIECE" });
    await api.ok(director.token, "create-inventory-item", { id: emptyItemId, name: "Filtre à air", unit: "PIECE" });
    const base = { itemId, branchCode: "DLA", paymentMethod: "CASH" };
    await api.ok(technician.token, "receive-stock", {
      ...base,
      ...first,
      quantity: 10,
      unitPriceMinor: 5_000,
      economicDate: "2026-12-01",
      supplierName: "Garage Akwa",
      warrantyStartDate: "2026-12-01",
      warrantyEndDate: "2027-12-01",
      warrantyKmLimit: 20_000,
    });
    await api.ok(technician.token, "register-supplier", { supplierId, displayName: "Tractafric", kind: "PARTS_SELLER" });
    await api.ok(
      technician.token,
      "receive-stock",
      { ...base, ...second, quantity: 4, unitPriceMinor: 5_500, economicDate: "2026-12-10", supplierId },
      {},
      2,
    );
    await api.ok(director.token, "reverse-stock-receipt", {
      receiptMovementId: first.movementId,
      ...undo,
      reasonCode: "WRONG_DETAILS",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  const history = (token: string, id = itemId, query = "") =>
    api.get(token, `/v1/inventory-items/${id}/movements${query}`);

  it("lists every receipt newest first, with its figures, the reversal and the original both kept", async () => {
    const reply = await history(director.token);
    expect(reply.status).toBe(200);
    const body = reply.body as StockMovementListResponse;
    expect(body.nextCursor).toBeNull();
    expect(body.items.map((row) => [row.kind, row.economicDate, row.quantity])).toEqual([
      ["RECEIPT", "2026-12-10", 4],
      // The reversal keeps its receipt's date and comes after it in number.
      ["RECEIPT_REVERSAL", "2026-12-01", -10],
      ["RECEIPT", "2026-12-01", 10],
    ]);
    const [latest, reversal, original] = body.items;
    expect(latest).toMatchObject({
      supplierId,
      supplierName: "Tractafric",
      unitPriceMinor: 5_500,
      valueMinor: 22_000,
      currency: "XAF",
      warrantyEndDate: null,
      reversedByMovementId: null,
      location: { name: "Magasin principal" },
      recordedBy: { principalId: technician.principalId, scope: "WORKSPACE" },
    });
    expect(original).toMatchObject({
      id: first.movementId,
      // Received by v1: the name as typed, no supplier.
      supplierId: null,
      supplierName: "Garage Akwa",
      unitPriceMinor: 5_000,
      valueMinor: 50_000,
      warrantyEndDate: "2027-12-01",
      reversedByMovementId: undo.reversalMovementId,
    });
    expect(reversal).toMatchObject({
      id: undo.reversalMovementId,
      reversesMovementId: first.movementId,
      unitPriceMinor: 5_000,
      valueMinor: -50_000,
      flags: [],
    });
  });

  it("sends the Technicien the same receipts by count, with no price or value (#834)", async () => {
    const body = (await history(technician.token)).body as StockMovementListResponse;
    expect(body.items.map((row) => [row.kind, row.quantity, row.unitPriceMinor, row.valueMinor])).toEqual([
      ["RECEIPT", 4, null, null],
      ["RECEIPT_REVERSAL", -10, null, null],
      ["RECEIPT", 10, null, null],
    ]);
    const detail = (await api.get(technician.token, `/v1/stock/movements/${first.movementId}`)).body as StockMovementDetail;
    expect(detail).toMatchObject({
      quantity: 10,
      supplierName: "Garage Akwa",
      unitPriceMinor: null,
      valueMinor: null,
      entry: { id: first.entryId, amountMinor: null, paymentMethod: "CASH" },
    });
  });

  it("pages with a keyset cursor, newest first", async () => {
    const page1 = (await history(director.token, itemId, "?limit=2")).body as StockMovementListResponse;
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = (await history(director.token, itemId, `?limit=2&cursor=${page1.nextCursor}`))
      .body as StockMovementListResponse;
    expect(page2.items.map((row) => row.id)).toEqual([first.movementId]);
    expect(page2.nextCursor).toBeNull();
    expect((await history(director.token, itemId, "?cursor=nonsense")).status).toBe(400);
  });

  it("refuses a forged cursor whose number or date Postgres cannot cast, on both movement lists (#840)", async () => {
    const forged = (value: string) => encodeKeysetCursor({ field: "date", direction: "desc" }, value, randomUUID());
    for (const value of ["2026-01-01#9999999999", "2026-01-01#2147483648", "2026-13-45#1", "0000-01-01#1"]) {
      const cursor = forged(value);
      expect((await history(director.token, itemId, `?cursor=${cursor}`)).status).toBe(400);
      expect((await api.get(director.token, `/v1/stock/movements?cursor=${cursor}`)).status).toBe(400);
    }
    expect((await history(director.token, itemId, `?cursor=${forged("2026-01-01#2147483647")}`)).status).toBe(200);
  });

  it("finds the movements of every part by number or by the part's name", async () => {
    const found = async (token: string, search: string) => {
      const reply = await api.get(token, `/v1/stock/movements?search=${encodeURIComponent(search)}`);
      expect(reply.status).toBe(200);
      return (reply.body as StockMovementListResponse).items;
    };
    const all = await found(technician.token, "à huile");
    expect(all).toHaveLength(3);
    const one = all[0]!;
    for (const search of [String(one.movementNumber), `#${one.movementNumber}`]) {
      expect((await found(technician.token, search)).map(({ id }) => id)).toEqual([one.id]);
    }
    expect(await found(technician.token, "à air")).toEqual([]);
    expect(await found(technician.token, "%")).toEqual([]);
    expect(await found(otherBranchTechnician.token, "à huile")).toEqual([]);
  });

  it("answers a part with no receipts with an empty list", async () => {
    const reply = await history(technician.token, emptyItemId);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ items: [], nextCursor: null });
  });

  it("shows one receipt with its invoice entry, files and warranty", async () => {
    const reply = await api.get(director.token, `/v1/stock/movements/${first.movementId}`);
    expect(reply.status).toBe(200);
    const detail = reply.body as StockMovementDetail;
    expect(detail).toMatchObject({
      id: first.movementId,
      kind: "RECEIPT",
      item: { id: itemId, name: "Filtre à huile", unit: "PIECE" },
      supplierName: "Garage Akwa",
      quantity: 10,
      unitPriceMinor: 5_000,
      valueMinor: 50_000,
      warrantyStartDate: "2026-12-01",
      warrantyEndDate: "2027-12-01",
      warrantyKmLimit: 20_000,
      reversedByMovementId: undo.reversalMovementId,
      entry: {
        id: first.entryId,
        status: "REVERSED",
        amountMinor: 50_000,
        paymentMethod: "CASH",
        reversalEntryId: undo.reversalEntryId,
      },
      evidence: [],
    });

    const back = (await api.get(technician.token, `/v1/stock/movements/${undo.reversalMovementId}`))
      .body as StockMovementDetail;
    expect(back).toMatchObject({ kind: "RECEIPT_REVERSAL", reasonCode: "WRONG_DETAILS", entry: { id: undo.reversalEntryId } });
  });

  it("keeps another branch's store out of a member's view", async () => {
    expect((await history(otherBranchTechnician.token)).body).toEqual({ items: [], nextCursor: null });
    expect((await api.get(otherBranchTechnician.token, `/v1/stock/movements/${first.movementId}`)).status).toBe(404);
    expect((await api.get(director.token, `/v1/stock/movements/${randomUUID()}`)).status).toBe(404);
  });

  it("refuses roles without Stock work, and everyone while Stock is off", async () => {
    expect((await history(driver.token)).status).toBe(403);
    expect((await api.get(driver.token, `/v1/stock/movements/${first.movementId}`)).status).toBe(403);
    await setModule(ctx.db, workspaceId, "INVENTORY", false);
    try {
      const off = await history(director.token);
      expect(off.status).toBe(403);
      expect(off.body).toEqual({ error: { code: "MODULE_DISABLED", metadata: { module: "INVENTORY" } } });
    } finally {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
    }
  });
});
