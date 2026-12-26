import { randomUUID } from "node:crypto";
import {
  financeOverviewResponse,
  stockOpenWorkResponse,
  type FinanceOverviewResponse,
  type StockLedgerResponse,
  type StockLevelListResponse,
  type StockSummary,
} from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches, categories, financialPostings, inventoryItems, purchaseReceipts, stockMovements } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { shiftMonth } from "./asset-finance.js";
import { currentBusinessDate } from "./business-date.js";

/**
 * One store story told by every screen at once: a tyre put on a truck, a count
 * one short, an order delivered in two parts and a transfer between branches.
 * None of them is money that moved, so company profit must not move and the
 * Dashboard must not name one as the reason profit changed. The only ordinary
 * entry is a repair of 85 000 last month, on the same truck.
 */
describe("a store month, on the Dashboard and in Stock", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let doualaId: string;
  let yaoundeId: string;
  let director: Actor;
  let admin: Actor;
  let yaoundeAdmin: Actor;
  let technician: Actor;
  let finance: Actor;
  let cashier: Actor;
  let truck: string;
  const tyre = randomUUID();
  const filter = randomUUID();
  const oil = randomUUID();
  const today = currentBusinessDate(new Date(), "Africa/Douala");
  const month = today.slice(0, 7);
  const lastMonth = shiftMonth(month, -1);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    doualaId = seeded.branch.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    yaoundeId = yaounde!.id;
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaoundeId] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER", branchIds: [doualaId] });
    truck = await seedAsset(ctx.app, director.token, { assetCode: "VH003" });

    await api.ok(director.token, "record-expense", {
      entryId: randomUUID(),
      branchCode: "DLA",
      categoryCode: "REPAIRS",
      economicDate: `${lastMonth}-01`,
      amountMinor: 85_000,
      paymentMethod: "CASH",
      postings: [{ assetId: truck, amountMinor: 85_000 }],
    });
    for (const [id, name, minimumQuantity] of [
      [tyre, "Pneu 315/80 R22.5", 4],
      [filter, "Filtre à huile", 12],
      [oil, "Huile moteur 15W40", undefined],
    ] as const) {
      await api.ok(admin.token, "create-inventory-item", {
        id,
        name,
        unit: "PIECE",
        ...(minimumQuantity === undefined ? {} : { minimumQuantity }),
      });
    }
    for (const [itemId, branchCode, quantity, unitPriceMinor] of [
      [tyre, "DLA", 4, 150_000],
      [tyre, "YDE", 2, 150_000],
      [filter, "DLA", 6, 5_000],
      [filter, "YDE", 3, 5_000],
    ] as const) {
      await api.ok(admin.token, "record-opening-stock", {
        movementId: randomUUID(),
        itemId,
        branchCode,
        quantity,
        unitPriceMinor,
        economicDate: today,
      });
    }
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function read<T>(url: string, token = director.token): Promise<T> {
    const reply = await api.get(token, url);
    expect(reply.status, `${url} ${JSON.stringify(reply.body)}`).toBe(200);
    return reply.body as T;
  }

  const overview = async (query = "", token = director.token): Promise<FinanceOverviewResponse> =>
    financeOverviewResponse.parse(await read(`/v1/finance/overview${query}`, token));

  /** The reasons add up to the change, whatever the store did (the invariant the "why" card rests on). */
  function expectReasonsToAddUp(body: FinanceOverviewResponse) {
    const effect = body.changes.reduce(
      (sum, line) => sum + (line.kind === "REVENUE" ? line.changeMinor : -line.changeMinor),
      0,
    );
    expect(effect).toBe(body.period.profitMinor! - body.comparison.profitMinor!);
    for (const line of body.changes) expect(line.changeMinor).toBe(line.periodMinor - line.comparisonMinor);
  }

  it("a tyre put on a truck costs the truck, not the company", async () => {
    await api.ok(admin.token, "issue-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId: tyre,
      quantity: 1,
      economicDate: today,
      assetId: truck,
    });
    const body = await overview();
    expect(body.vehicles!.find((vehicle) => vehicle.assetId === truck)).toMatchObject({
      expenseMinor: 150_000,
      profitMinor: -150_000,
    });
    expect(body.companyProfit!.period).toEqual({
      vehicleProfitMinor: -150_000,
      revenueWithoutVehicleMinor: 0,
      companyCostsMinor: -150_000,
      ordinaryCompanyCostsMinor: 0,
      partsFromStoreMinor: 150_000,
      companyProfitMinor: 0,
    });
    expect(body.stockMoves).toMatchObject({ partsOnVehicles: { periodMinor: 150_000, comparisonMinor: 0 } });
  });

  it("names the money that moved as the reason, never the tyre", async () => {
    const body = await overview();
    expect(body.changes).toEqual([
      {
        kind: "CATEGORY",
        category: { code: "REPAIRS", labelFr: expect.any(String), labelEn: expect.any(String) },
        periodMinor: 0,
        comparisonMinor: 85_000,
        changeMinor: -85_000,
      },
    ]);
    expectReasonsToAddUp(body);
  });

  it("says nothing is posted yet instead of a profit of zero", async () => {
    const body = await overview();
    expect(body.counted).toMatchObject({ postedEntries: 0, comparisonPostedEntries: 1 });
    expect(body.summary).toMatchObject({ template: "NOT_ENOUGH_DATA", shortOf: "ENTRIES", reason: null });
  });

  it("dates the figures it returns", async () => {
    const before = Date.now();
    const body = await overview();
    expect(Date.parse(body.asOf)).toBeGreaterThanOrEqual(before - 1_000);
    expect(Date.parse(body.asOf)).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it("compares last month whole with the month before it", async () => {
    const body = await overview("?range=LAST_MONTH");
    expect(body.period.from).toBe(`${lastMonth}-01`);
    expect(body.period.to < `${month}-01`).toBe(true);
    expect(body.comparison.from).toBe(`${shiftMonth(lastMonth, -1)}-01`);
    expect(body.period.expenseMinor).toBe(85_000);
    expect(body.counted).toMatchObject({ postedEntries: 1, comparisonPostedEntries: 0 });
    expectReasonsToAddUp(body);
  });

  it("keeps the store's figures from the cashier, who does not read stock value", async () => {
    const body = await overview("", cashier.token);
    expect(body.stockMoves).toBeNull();
    expect(body.changes.map((line) => line.category?.code)).toEqual(["REPAIRS"]);
  });

  const stockSummary = (query = "", token = director.token) => read<StockSummary>(`/v1/stock/summary${query}`, token);
  const levels = (query = "", token = director.token) => read<StockLevelListResponse>(`/v1/stock/levels${query}`, token);
  const ledger = (query = "", token = director.token) => read<StockLedgerResponse>(`/v1/stock/movements${query}`, token);
  const openWork = async (query = "", token = director.token) =>
    stockOpenWorkResponse.parse(await read(`/v1/stock/open-work${query}`, token));
  const levelOf = async (itemId: string, query = "", token = director.token) =>
    (await levels(query, token)).items.find((row) => row.id === itemId)!;
  const inBranch = (branchId: string) => `?branchId=${branchId}`;

  async function workOn(id: string, token = director.token) {
    return (await openWork("", token)).items.find((item) => item.id === id);
  }

  /** `canAct` is a promise about the command: someone it says no to is refused, and nothing changes. */
  async function expectRefused(who: Actor, name: string, payload: Record<string, unknown>, expectedVersion: number) {
    const reply = await api.send(who.token, name, payload, { expectedVersion });
    expect(reply.status, `${name} by ${who.displayName}`).toBeGreaterThanOrEqual(400);
  }

  describe("a count one tyre short", () => {
    const countId = randomUUID();
    let before: StockSummary;

    it("moves nothing while it waits, and says who decides it", async () => {
      before = await stockSummary();
      expect(before).toMatchObject({ storeValueMinor: 795_000, countsWaiting: 0 });
      await api.ok(technician.token, "count-stock", {
        countId,
        itemId: tyre,
        branchCode: "DLA",
        countedQuantity: 2,
        reasonCode: "LOST",
      });
      expect(await stockSummary()).toMatchObject({ storeValueMinor: before.storeValueMinor, countsWaiting: 1 });
      expect((await levelOf(tyre)).quantity).toBe(5);
      expect((await overview()).stockMoves!.countDifferences).toEqual({ periodMinor: 0, comparisonMinor: 0 });

      expect(await workOn(countId, admin.token)).toMatchObject({
        kind: "COUNT",
        step: "DECIDE_COUNT",
        branch: { id: doualaId },
        roles: ["ADMIN"],
        canAct: true,
        handedOverBy: { principalId: technician.principalId },
        count: { item: { id: tyre }, countedQuantity: 2, systemQuantity: 3 },
      });
      // Direction decides only an Administrateur's count, and the Technicien counted this one.
      expect(await workOn(countId)).toMatchObject({ canAct: false });
      expect(await workOn(countId, technician.token)).toMatchObject({ canAct: false });
      const decision = { countId, movementId: randomUUID(), entryId: randomUUID() };
      await expectRefused(director, "approve-stock-count", decision, 1);
      await expectRefused(technician, "approve-stock-count", decision, 1);
      // Yaoundé's Administrateur does not see Douala's count at all.
      expect(await workOn(countId, yaoundeAdmin.token)).toBeUndefined();
    });

    it("takes one tyre and its value once approved, and leaves profit alone", async () => {
      const movementId = randomUUID();
      await api.ok(admin.token, "approve-stock-count", { countId, movementId, entryId: randomUUID() }, { expectedVersion: 1 });
      expect(await stockSummary()).toMatchObject({ storeValueMinor: before.storeValueMinor - 150_000, countsWaiting: 0 });
      expect((await levelOf(tyre)).quantity).toBe(4);
      expect(await workOn(countId)).toBeUndefined();

      const body = await overview();
      expect(body.stockMoves!.countDifferences).toEqual({ periodMinor: 150_000, comparisonMinor: 0 });
      expect(body.companyProfit!.period.companyProfitMinor).toBe(0);
      expectReasonsToAddUp(body);

      // The movement leads back to the count that caused it.
      const [row] = (await ledger("?kind=ADJUSTMENT")).items;
      expect(row).toMatchObject({ id: movementId, quantity: -1, valueMinor: -150_000, count: { id: countId } });
    });
  });

  describe("an order for 1 200 000, delivered in two parts worth 1 100 000", () => {
    const orderId = randomUUID();
    const revisionId = randomUUID();
    const tyreLine = randomUUID();
    const filterLine = randomUUID();
    const receipts: Array<{ entryId: string; goodsMinor: number }> = [];
    let before: StockSummary;

    const version = async () => (await read<{ rowVersion: number }>(`/v1/purchase-orders/${orderId}`)).rowVersion;

    async function receive(tyres: number, filters: number, goodsMinor: number) {
      const entryId = randomUUID();
      await api.ok(
        technician.token,
        "receive-purchase-order",
        {
          orderId,
          receiptId: randomUUID(),
          entryId,
          economicDate: today,
          lines: [
            { lineKey: tyreLine, movementId: randomUUID(), quantity: tyres },
            { lineKey: filterLine, movementId: randomUUID(), quantity: filters },
          ],
          refusals: [],
        },
        { expectedVersion: await version() },
      );
      receipts.push({ entryId, goodsMinor });
    }

    it("moves nothing while it waits for approval or for the goods", async () => {
      before = await stockSummary();
      const supplierId = randomUUID();
      await api.ok(admin.token, "register-supplier", { supplierId, displayName: "Pneus du Wouri", kind: "PARTS_SELLER" });
      await api.ok(technician.token, "submit-purchase-order", {
        orderId,
        revisionId,
        branchCode: "DLA",
        supplierId,
        lines: [
          { lineKey: tyreLine, itemId: tyre, quantity: 8, unitPriceMinor: 125_000 },
          { lineKey: filterLine, itemId: filter, quantity: 4, unitPriceMinor: 50_000 },
        ],
      });
      expect(await workOn(orderId)).toMatchObject({
        step: "DECIDE_ORDER",
        roles: expect.arrayContaining(["ADMIN", "DIRECTOR"]),
        canAct: true,
        handedOverBy: { principalId: technician.principalId },
        order: { supplierName: "Pneus du Wouri", totalMinor: 1_200_000, orderedUnits: 12, receivedUnits: 0 },
      });
      expect(await workOn(orderId, technician.token)).toMatchObject({ canAct: false });
      await expectRefused(technician, "approve-purchase-order", { orderId, revisionId }, await version());

      await api.ok(admin.token, "approve-purchase-order", { orderId, revisionId }, { expectedVersion: await version() });
      expect(await workOn(orderId, technician.token)).toMatchObject({
        step: "RECEIVE_ORDER",
        canAct: true,
        handedOverBy: { principalId: admin.principalId },
      });
      expect(await stockSummary()).toMatchObject({ storeValueMinor: before.storeValueMinor });
      expect((await overview()).stockMoves!.receivedNotInvoiced).toEqual({ periodMinor: 0, comparisonMinor: 0 });
    });

    it("counts each receipt as goods with no invoice yet, tied to its own entry", async () => {
      await receive(6, 1, 800_000);
      expect(await workOn(orderId)).toMatchObject({ step: "RECEIVE_ORDER", order: { orderedUnits: 12, receivedUnits: 7 } });
      expect((await overview()).stockMoves!.receivedNotInvoiced.periodMinor).toBe(800_000);
      await receive(2, 1, 300_000);

      const body = await overview();
      expect(body.stockMoves!.receivedNotInvoiced).toEqual({ periodMinor: 1_100_000, comparisonMinor: 0 });
      expect(await stockSummary()).toMatchObject({ storeValueMinor: before.storeValueMinor + 1_100_000 });

      // The link is the record, not the matching amount: each receipt names the entry it wrote.
      const rows = await ctx.db
        .select({
          entryId: purchaseReceipts.allocationEntryId,
          orderId: purchaseReceipts.orderId,
          amountMinor: financialPostings.amountMinor,
        })
        .from(purchaseReceipts)
        .innerJoin(financialPostings, eq(financialPostings.financialEntryId, purchaseReceipts.allocationEntryId))
        .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
        .where(and(eq(purchaseReceipts.workspaceId, workspaceId), eq(categories.code, "STOCK_RECEIVED_NOT_INVOICED")));
      expect(rows).toHaveLength(2);
      for (const receipt of receipts) {
        expect(rows).toContainEqual({ entryId: receipt.entryId, orderId, amountMinor: BigInt(-receipt.goodsMinor) });
      }
    });

    it("is neither a saving nor an expense on the Dashboard", async () => {
      const body = await overview();
      expect(body.changes.map((line) => line.category?.code)).toEqual(["REPAIRS"]);
      expect(body.companyProfit!.period).toMatchObject({
        ordinaryCompanyCostsMinor: 0,
        partsFromStoreMinor: 150_000,
        companyProfitMinor: 0,
      });
      expectReasonsToAddUp(body);
      // The first tyre and the receipts are on the books, and the largest expenses still add up to none.
      expect(body.period.expenseMinor).toBe(0);
      expect(body.topExpenses).toEqual({ categories: [], rest: null });
    });
  });

  describe("two tyres sent from Douala to Yaoundé", () => {
    const transferId = randomUUID();
    const lineKey = randomUUID();
    let before: StockSummary;
    let tyreValue: number;

    const version = async () => (await read<{ rowVersion: number }>(`/v1/transfer-orders/${transferId}`)).rowVersion;

    it("moves nothing until the source sends them", async () => {
      before = await stockSummary();
      tyreValue = (await levelOf(tyre)).valueMinor!;
      await api.ok(yaoundeAdmin.token, "submit-transfer-order", {
        transferId,
        sourceBranchCode: "DLA",
        destinationBranchCode: "YDE",
        lines: [{ lineKey, itemId: tyre, quantity: 2 }],
      });
      expect(await workOn(transferId)).toMatchObject({
        step: "DECIDE_TRANSFER",
        branch: { id: doualaId },
        canAct: true,
        transfer: { source: { id: doualaId }, destination: { id: yaoundeId }, requestedUnits: 2, inTransitUnits: 0, itemCount: 1, onlyItem: { quantity: 2 } },
      });
      expect(await workOn(transferId, yaoundeAdmin.token)).toMatchObject({ canAct: false });
      await expectRefused(yaoundeAdmin, "approve-transfer-order", { transferId }, await version());

      await api.ok(admin.token, "approve-transfer-order", { transferId }, { expectedVersion: await version() });
      expect(await workOn(transferId, technician.token)).toMatchObject({
        step: "DISPATCH_TRANSFER",
        branch: { id: doualaId },
        canAct: true,
      });
      const { asOf: _asOf, ...figures } = await stockSummary();
      expect(before).toMatchObject(figures);
    });

    it("shows what is on the road beside the shelves, never inside them and never lost", async () => {
      await api.ok(
        technician.token,
        "dispatch-transfer",
        { transferId, economicDate: today, lines: [{ lineKey, movementId: randomUUID(), quantity: 2 }] },
        { expectedVersion: await version() },
      );
      const summary = await stockSummary();
      expect(summary.inTransit).toMatchObject({ outgoingUnits: 2, incomingUnits: 2, outgoingItems: 1, incomingItems: 1 });
      expect(summary.inTransit.valueMinor).toBeGreaterThan(0);
      expect(summary.storeValueMinor + summary.inTransit.valueMinor).toBe(before.storeValueMinor);

      const row = await levelOf(tyre);
      expect(row).toMatchObject({ quantity: 10, inTransit: { outgoingUnits: 2, incomingUnits: 2 } });
      expect(row.branches).toEqual([
        { id: doualaId, name: expect.any(String), quantity: 8 },
        { id: yaoundeId, name: "Yaoundé", quantity: 2 },
      ]);
      expect(row.valueMinor! + summary.inTransit.valueMinor).toBe(tyreValue);

      // Each end sees its own half; the value stays with the branch that sent them.
      expect((await stockSummary(inBranch(doualaId))).inTransit).toMatchObject({
        outgoingUnits: 2,
        incomingUnits: 0,
        valueMinor: summary.inTransit.valueMinor,
      });
      expect((await stockSummary(inBranch(yaoundeId))).inTransit).toEqual({
        outgoingUnits: 0,
        incomingUnits: 2,
        outgoingItems: 0,
        incomingItems: 1,
        valueMinor: 0,
      });
    });

    it("waits for the destination, and not for whoever sent them", async () => {
      expect(await workOn(transferId, yaoundeAdmin.token)).toMatchObject({
        step: "CONFIRM_ARRIVAL",
        branch: { id: yaoundeId },
        canAct: true,
        handedOverBy: { principalId: technician.principalId },
        transfer: { inTransitUnits: 2 },
      });
      expect(await workOn(transferId, technician.token)).toMatchObject({ canAct: false });
      await expectRefused(
        technician,
        "confirm-transfer-arrival",
        {
          transferId,
          confirmationId: randomUUID(),
          sourceEntryId: randomUUID(),
          destinationEntryId: randomUUID(),
          economicDate: today,
          lines: [{ lineKey, movementId: randomUUID(), quantity: 2 }],
        },
        await version(),
      );
    });

    it("asks the source to settle what did not arrive, then closes with every unit accounted for", async () => {
      await api.ok(
        yaoundeAdmin.token,
        "confirm-transfer-arrival",
        {
          transferId,
          confirmationId: randomUUID(),
          sourceEntryId: randomUUID(),
          destinationEntryId: randomUUID(),
          economicDate: today,
          lines: [{ lineKey, movementId: randomUUID(), quantity: 1 }],
        },
        { expectedVersion: await version() },
      );
      expect(await workOn(transferId, admin.token)).toMatchObject({
        step: "SETTLE_MISSING",
        branch: { id: doualaId },
        canAct: true,
        handedOverBy: { principalId: yaoundeAdmin.principalId },
        transfer: { inTransitUnits: 1, itemCount: 1, onlyItem: { quantity: 1 } },
      });
      expect(await workOn(transferId, yaoundeAdmin.token)).toMatchObject({ canAct: false });
      const half = await stockSummary();
      expect(half.inTransit).toMatchObject({ outgoingUnits: 1, incomingUnits: 1 });
      expect(half.storeValueMinor + half.inTransit.valueMinor).toBe(before.storeValueMinor);

      await api.ok(
        admin.token,
        "settle-transfer-discrepancy",
        {
          transferId,
          settlementId: randomUUID(),
          lineKey,
          outcome: "BACK_AT_SOURCE",
          quantity: 1,
          reason: "Left on the bench",
          economicDate: today,
          movementId: randomUUID(),
          entryId: randomUUID(),
        },
        { expectedVersion: await version() },
      );
      expect(await workOn(transferId)).toBeUndefined();
      const after = await stockSummary();
      expect(after.inTransit).toEqual({ outgoingUnits: 0, incomingUnits: 0, outgoingItems: 0, incomingItems: 0, valueMinor: 0 });
      expect(after.storeValueMinor).toBe(before.storeValueMinor);
      expect((await levelOf(tyre)).branches.map((row) => row.quantity)).toEqual([9, 3]);
      expectReasonsToAddUp(await overview());
    });
  });

  describe("the branch the reader picked", () => {
    it("narrows every Stock read to that branch, and the branches add up to the whole", async () => {
      const [whole, douala, yaounde] = await Promise.all([
        stockSummary(),
        stockSummary(inBranch(doualaId)),
        stockSummary(inBranch(yaoundeId)),
      ]);
      expect(douala.storeValueMinor + yaounde.storeValueMinor).toBe(whole.storeValueMinor);
      expect(douala.storeValueMinor).not.toBe(whole.storeValueMinor);

      expect((await levelOf(tyre, inBranch(doualaId))).quantity).toBe(9);
      expect((await levelOf(tyre, inBranch(yaoundeId))).quantity).toBe(3);
      expect((await levelOf(tyre)).quantity).toBe(12);

      const all = (await ledger()).items.length;
      const atDouala = (await ledger(inBranch(doualaId))).items;
      const atYaounde = (await ledger(inBranch(yaoundeId))).items;
      expect(new Set(atDouala.map((row) => row.location.branchId))).toEqual(new Set([doualaId]));
      expect(new Set(atYaounde.map((row) => row.location.branchId))).toEqual(new Set([yaoundeId]));
      expect(atDouala.length + atYaounde.length).toBe(all);
    });

    it("narrows counts and orders to their branch and keeps a transfer at both ends", async () => {
      const countOf = async (path: string, query = "") =>
        (await read<{ items: unknown[] }>(`${path}${query}`)).items.length;
      expect(await countOf("/v1/stock/counts", inBranch(doualaId))).toBe(1);
      expect(await countOf("/v1/stock/counts", inBranch(yaoundeId))).toBe(0);
      expect(await countOf("/v1/purchase-orders", inBranch(doualaId))).toBe(1);
      expect(await countOf("/v1/purchase-orders", inBranch(yaoundeId))).toBe(0);
      expect(await countOf("/v1/transfer-orders", inBranch(doualaId))).toBe(1);
      expect(await countOf("/v1/transfer-orders", inBranch(yaoundeId))).toBe(1);
      expect((await openWork(inBranch(doualaId))).items.map((item) => item.kind)).toEqual(["PURCHASE_ORDER"]);
      expect((await openWork(inBranch(yaoundeId))).items).toEqual([]);
    });

    it("never widens what the caller may see", async () => {
      expect(await stockSummary(inBranch(doualaId), yaoundeAdmin.token)).toMatchObject({
        storeValueMinor: 0,
        partsInStock: 0,
        countsWaiting: 0,
      });
      expect((await ledger(inBranch(doualaId), yaoundeAdmin.token)).items).toEqual([]);
      expect((await openWork(inBranch(doualaId), yaoundeAdmin.token)).items).toEqual([]);
      expect((await levelOf(tyre, inBranch(doualaId), yaoundeAdmin.token)).quantity).toBe(0);
    });

    it("refuses a branch that is not an id instead of ignoring it", async () => {
      for (const path of ["summary", "levels", "movements", "counts", "open-work"]) {
        expect((await api.get(director.token, `/v1/stock/${path}?branchId=DLA`)).status, path).toBe(400);
      }
    });
  });

  describe("items under their minimum", () => {
    it("compares the whole company's shelves with the minimum and says which items have none", async () => {
      // 6 + 3 opened, 2 delivered: 11 filters for a minimum of 12. 12 tyres for a minimum of 4.
      expect((await stockSummary()).belowMinimum).toEqual({ below: 1, withMinimum: 2, withoutMinimum: 1 });
      const low = await levels("?only=below_minimum");
      expect(low.minimumsChecked).toBe(true);
      expect(low.items.map((row) => [row.id, row.minimumCheck])).toEqual([
        [filter, { companyQuantity: 11, below: true }],
      ]);
      expect((await levelOf(oil)).minimumCheck).toBeNull();
      expect((await levelOf(tyre)).minimumCheck).toEqual({ companyQuantity: 12, below: false });
    });

    it("keeps the company's figure when one branch is picked: the minimum is not per branch", async () => {
      expect((await stockSummary(inBranch(yaoundeId))).belowMinimum).toMatchObject({ below: 1 });
      expect(await levelOf(tyre, inBranch(yaoundeId))).toMatchObject({
        quantity: 3,
        minimumCheck: { companyQuantity: 12, below: false },
      });
    });

    it("does not check an inactive item, even while it still holds stock", async () => {
      const setActive = (active: boolean) => ctx.db.update(inventoryItems).set({ active }).where(eq(inventoryItems.id, filter));
      await setActive(false);
      const [row, summary, low] = [await levelOf(filter), await stockSummary(), await levels("?only=below_minimum")];
      await setActive(true);
      expect(row).toMatchObject({ active: false, quantity: 11, minimumCheck: null });
      expect(summary.belowMinimum).toMatchObject({ below: 0, withMinimum: 1 });
      expect(low.items).toEqual([]);
    });

    it("says it cannot tell to someone who does not read every store", async () => {
      expect((await stockSummary("", yaoundeAdmin.token)).belowMinimum).toBeNull();
      const body = await levels("?only=below_minimum", yaoundeAdmin.token);
      expect(body).toMatchObject({ minimumsChecked: false, items: [] });
    });
  });

  describe("what the open-work answer covers", () => {
    it("names the kinds it read, so a missing one is not taken for nothing waiting", async () => {
      expect((await openWork()).kinds).toEqual(["COUNT", "PURCHASE_ORDER", "TRANSFER"]);
      expect((await openWork("", finance.token)).kinds).toEqual(["TRANSFER"]);
      await setModule(ctx.db, workspaceId, "PURCHASING", false);
      const withoutOrders = await openWork();
      await setModule(ctx.db, workspaceId, "PURCHASING", true);
      expect(withoutOrders.kinds).toEqual(["COUNT", "TRANSFER"]);
      expect(withoutOrders.items).toEqual([]);
    });

    it("refuses the cashier, who does not read stock", async () => {
      expect((await api.get(cashier.token, "/v1/stock/open-work")).status).toBe(403);
    });
  });

  it("keeps the store's value equal to the sum of every movement", async () => {
    const movements = await ctx.db.select().from(stockMovements).where(eq(stockMovements.workspaceId, workspaceId));
    const total = movements.reduce((sum, row) => sum + row.valueMinor, 0n);
    expect((await stockSummary()).storeValueMinor).toBe(Number(total));
    for (const itemId of [tyre, filter]) {
      const own = movements.filter((row) => row.itemId === itemId);
      expect(await levelOf(itemId)).toMatchObject({
        quantity: own.reduce((sum, row) => sum + row.quantity, 0),
        valueMinor: Number(own.reduce((sum, row) => sum + row.valueMinor, 0n)),
      });
    }
  });
});
