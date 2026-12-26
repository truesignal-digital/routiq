import { randomUUID } from "node:crypto";
import type { StockLedgerResponse, StockLevelListResponse, StockSummary } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches, stockBuckets, stockMovements } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * Stock slice 5 (#760): the store's value on the Overview, the parts list with
 * quantity, average price and value, and the store-wide Movements tab. Value
 * goes to Direction, the Administrateur and Finance (Proposed 2); the
 * Technicien reads quantities; the counter and drivers have no Stock access.
 */
describe("stock overview reads", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let admin: Actor;
  let finance: Actor;
  let technician: Actor;
  let yaoundeTechnician: Actor;
  let cashier: Actor;
  let driver: Actor;
  let assetId: string;
  const filters = randomUUID();
  const wipers = randomUUID();
  const belts = randomUUID();
  const idle = randomUUID();
  const today = new Date().toISOString().slice(0, 10);
  let filtersIssueId: string;

  async function receive(itemId: string, quantity: number, unitPriceMinor: number, branchCode = "DLA") {
    const movementId = randomUUID();
    await api.ok(director.token, "receive-stock", {
      movementId,
      entryId: randomUUID(),
      itemId,
      branchCode,
      quantity,
      unitPriceMinor,
      economicDate: today,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    });
    return movementId;
  }

  async function issue(itemId: string, quantity: number) {
    const movementId = randomUUID();
    await api.send(technician.token, "issue-stock", {
      movementId,
      entryId: randomUUID(),
      itemId,
      quantity,
      economicDate: today,
      assetId,
    });
    return movementId;
  }

  const summary = (token: string) => api.get(token, "/v1/stock/summary");
  const levels = (token: string, query = "") => api.get(token, `/v1/stock/levels${query}`);
  const ledger = (token: string, query = "") => api.get(token, `/v1/stock/movements${query}`);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [seeded.branch.id] });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [seeded.branch.id] });
    yaoundeTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [yaounde!.id] });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    assetId = await seedAsset(ctx.app, director.token, { assetCode: "LT-101" });

    await api.ok(director.token, "create-inventory-item", { id: filters, name: "Filtre à huile", unit: "PIECE" });
    await api.ok(director.token, "create-inventory-item", { id: wipers, name: "Balais d'essuie-glace", unit: "PAIR" });
    await api.ok(director.token, "create-inventory-item", { id: belts, name: "Courroie", unit: "PIECE" });
    await api.ok(director.token, "create-inventory-item", { id: idle, name: "Ampoule", unit: "PIECE" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("receives 10 filters at 5 000: the store is worth 50 000 XAF", async () => {
    await receive(filters, 10, 5_000);
    const reply = await summary(director.token);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      asOf: expect.any(String),
      storeValueMinor: 50_000,
      currency: "XAF",
      partCount: 4,
      partsInStock: 1,
      negativeBalanceCount: 0,
      countsWaiting: 0,
      inTransit: { outgoingUnits: 0, incomingUnits: 0, outgoingItems: 0, incomingItems: 0, valueMinor: 0 },
      belowMinimum: { below: 0, withMinimum: 0, withoutMinimum: 4 },
    } satisfies StockSummary);
  });

  it("issues 4: the store is worth 30 000 XAF and the part shows 6 at 5 000 for 30 000", async () => {
    filtersIssueId = await issue(filters, 4);
    expect((await summary(director.token)).body).toMatchObject({ storeValueMinor: 30_000 });

    const body = (await levels(director.token)).body as StockLevelListResponse;
    expect(body.valueShown).toBe(true);
    expect(body.items.find((row) => row.id === filters)).toMatchObject({
      name: "Filtre à huile",
      quantity: 6,
      averageUnitCostMinor: 5_000,
      valueMinor: 30_000,
      negativeBalance: false,
    });
  });

  it("totals the parts list to the franc, rounds the average for display only, and says when it includes flagged parts", async () => {
    // 3 belts for 10 000: the average shows 3 333, the value stays 10 000.
    await receive(belts, 1, 3_000);
    await receive(belts, 2, 3_500);
    // Wipers: 1 received at 2 000, 3 issued: a negative balance.
    await receive(wipers, 1, 2_000);
    await issue(wipers, 3);

    const reply = await levels(admin.token);
    expect(reply.status).toBe(200);
    const body = reply.body as StockLevelListResponse;
    const byId = new Map(body.items.map((row) => [row.id, row]));
    expect(byId.get(belts)).toMatchObject({ quantity: 3, averageUnitCostMinor: 3_333, valueMinor: 10_000 });
    expect(byId.get(wipers)).toMatchObject({ quantity: -2, negativeBalance: true });
    expect(byId.get(idle)).toMatchObject({ quantity: 0, averageUnitCostMinor: null, valueMinor: 0 });

    const sumOfRows = body.items.reduce((sum, row) => sum + (row.valueMinor ?? 0), 0);
    expect(body.total).toEqual({ valueMinor: sumOfRows, currency: "XAF", includesFlagged: true, flaggedParts: 1 });
    // The list's total is the Overview's store value.
    const overview = (await summary(finance.token)).body as StockSummary;
    expect(overview).toMatchObject({ storeValueMinor: sumOfRows, partsInStock: 2, negativeBalanceCount: 1 });
  });

  it("keeps the total equal to the sum of every page's rows", async () => {
    const first = (await levels(director.token, "?limit=2")).body as StockLevelListResponse;
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = (await levels(director.token, `?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`))
      .body as StockLevelListResponse;
    expect(second.nextCursor).toBeNull();
    const rows = [...first.items, ...second.items];
    expect(rows.map((row) => row.name)).toEqual(["Ampoule", "Balais d'essuie-glace", "Courroie", "Filtre à huile"]);
    expect(first.total?.valueMinor).toBe(rows.reduce((sum, row) => sum + (row.valueMinor ?? 0), 0));
  });

  it("filters the parts below zero", async () => {
    const body = (await levels(director.token, "?only=negative")).body as StockLevelListResponse;
    expect(body.items.map((row) => row.id)).toEqual([wipers]);
    expect(body.total).toMatchObject({ includesFlagged: true, flaggedParts: 1 });
  });

  it("keeps every bucket equal to the sum of its part's movements", async () => {
    // A return and a reversal too, so every kind so far is in the ledger.
    await api.ok(technician.token, "return-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      issueMovementId: filtersIssueId,
      quantity: 1,
      economicDate: today,
    });
    const belt = await receive(belts, 1, 4_000);
    await api.ok(director.token, "reverse-stock-receipt", {
      receiptMovementId: belt,
      reversalMovementId: randomUUID(),
      reversalEntryId: randomUUID(),
      reasonCode: "WRONG_DETAILS",
    });

    const buckets = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.workspaceId, workspaceId));
    const movements = await ctx.db.select().from(stockMovements).where(eq(stockMovements.workspaceId, workspaceId));
    expect(buckets.length).toBeGreaterThan(0);
    for (const bucket of buckets) {
      const own = movements.filter((row) => row.itemId === bucket.itemId && row.locationId === bucket.locationId);
      expect(bucket.qtyOnHand).toBe(own.reduce((sum, row) => sum + BigInt(row.quantity), 0n));
      expect(bucket.totalValueMinor).toBe(own.reduce((sum, row) => sum + row.valueMinor, 0n));
    }
    // And the Overview reads the same figure as the ledger's sum.
    const ledgerValue = movements.reduce((sum, row) => sum + row.valueMinor, 0n);
    expect((await summary(director.token)).body).toMatchObject({ storeValueMinor: Number(ledgerValue) });
  });

  it("gives the Technicien quantities and flags, never value", async () => {
    const reply = await levels(technician.token);
    expect(reply.status).toBe(200);
    const body = reply.body as StockLevelListResponse;
    expect(body.valueShown).toBe(false);
    expect(body.total).toBeNull();
    expect(body.items.find((row) => row.id === filters)).toMatchObject({
      quantity: 7,
      averageUnitCostMinor: null,
      valueMinor: null,
    });
    expect(body.items.find((row) => row.id === wipers)).toMatchObject({ negativeBalance: true });
    expect(body.items.every((row) => row.valueMinor === null && row.averageUnitCostMinor === null)).toBe(true);

    const moves = (await ledger(technician.token)).body as StockLedgerResponse;
    expect(moves.valueShown).toBe(false);
    expect(moves.items.length).toBeGreaterThan(0);
    expect(moves.items.every((row) => row.valueMinor === null && row.unitPriceMinor === null)).toBe(true);

    expect((await summary(technician.token)).status).toBe(403);
  });

  it("refuses the counter and drivers every Stock read", async () => {
    for (const actor of [cashier, driver]) {
      expect((await summary(actor.token)).status).toBe(403);
      expect((await levels(actor.token)).status).toBe(403);
      expect((await ledger(actor.token)).status).toBe(403);
    }
  });

  it("lists every movement of the store newest first, with its part, filterable by kind and part", async () => {
    const reply = await ledger(director.token);
    expect(reply.status).toBe(200);
    const body = reply.body as StockLedgerResponse;
    expect(body.valueShown).toBe(true);
    const numbers = body.items.map((row) => row.movementNumber);
    expect(numbers).toEqual([...numbers].sort((a, b) => b - a));
    expect(new Set(body.items.map((row) => row.kind))).toEqual(
      new Set(["RECEIPT", "RECEIPT_REVERSAL", "ISSUE", "RETURN"]),
    );
    const firstReceipt = body.items.at(-1);
    expect(firstReceipt).toMatchObject({
      kind: "RECEIPT",
      quantity: 10,
      unitPriceMinor: 5_000,
      valueMinor: 50_000,
      item: { id: filters, name: "Filtre à huile", unit: "PIECE" },
    });

    const issues = (await ledger(director.token, "?kind=ISSUE")).body as StockLedgerResponse;
    expect(issues.items.map((row) => [row.item.name, row.quantity, row.asset?.assetCode])).toEqual([
      ["Balais d'essuie-glace", -3, "LT-101"],
      ["Filtre à huile", -4, "LT-101"],
    ]);
    expect(issues.items[0]?.flags).toEqual(["NEGATIVE_BALANCE"]);

    const ofFilters = (await ledger(director.token, `?itemId=${filters}`)).body as StockLedgerResponse;
    expect(ofFilters.items.map((row) => row.kind)).toEqual(["RETURN", "ISSUE", "RECEIPT"]);

    const paged = (await ledger(director.token, "?limit=3")).body as StockLedgerResponse;
    const rest = (await ledger(director.token, `?limit=50&cursor=${encodeURIComponent(paged.nextCursor!)}`))
      .body as StockLedgerResponse;
    expect([...paged.items, ...rest.items].map((row) => row.id)).toEqual(body.items.map((row) => row.id));

    expect((await ledger(director.token, "?kind=SOLD")).status).toBe(400);
  });

  it("shows a caller only the stores of their branches", async () => {
    // Yaoundé's store gets its own filters; Douala's technician never sees them.
    await receive(filters, 2, 6_000, "YDE");
    const douala = (await levels(technician.token)).body as StockLevelListResponse;
    expect(douala.items.find((row) => row.id === filters)?.quantity).toBe(7);
    const yaounde = (await levels(yaoundeTechnician.token)).body as StockLevelListResponse;
    expect(yaounde.items.find((row) => row.id === filters)?.quantity).toBe(2);
    expect(yaounde.items.find((row) => row.id === wipers)).toMatchObject({ quantity: 0, negativeBalance: false });
    const yaoundeMoves = (await ledger(yaoundeTechnician.token)).body as StockLedgerResponse;
    expect(yaoundeMoves.items.map((row) => row.kind)).toEqual(["RECEIPT"]);
    // The Douala admin's store value leaves Yaoundé out; Direction sees both.
    const doualaValue = ((await summary(admin.token)).body as StockSummary).storeValueMinor;
    const allValue = ((await summary(director.token)).body as StockSummary).storeValueMinor;
    expect(allValue - doualaValue).toBe(12_000);
  });

  it("counts the counts waiting in the caller's stores, and gives Finance none (#759)", async () => {
    // Douala holds 7 filters; the technician counts 5 and the count waits.
    await api.ok(technician.token, "count-stock", {
      countId: randomUUID(),
      itemId: filters,
      branchCode: "DLA",
      countedQuantity: 5,
      reasonCode: "LOST",
    });
    expect(((await summary(director.token)).body as StockSummary).countsWaiting).toBe(1);
    expect(((await summary(admin.token)).body as StockSummary).countsWaiting).toBe(1);
    // Finance reads the store's value, not its counts.
    expect(((await summary(finance.token)).body as StockSummary).countsWaiting).toBeNull();
    // A waiting count changes no balance.
    const douala = (await levels(technician.token)).body as StockLevelListResponse;
    expect(douala.items.find((row) => row.id === filters)?.quantity).toBe(7);
  });

  it("refuses every Stock overview read while Stock is off", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", false);
    try {
      for (const read of [summary, levels, ledger]) {
        expect((await read(director.token)).status).not.toBe(200);
      }
    } finally {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
    }
  });
});
