import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { financialEntries } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * Both sides of the allocation entry on every read it touches (docs/specs/
 * stock.md, "The allocation entry"; #758). Reads that LIST or COUNT entries
 * leave it out: Money's entry list, the approval queue, the export, the
 * entries counted on the Overview and in the months, the missing-receipt
 * counts. Reads that SUM postings take its postings in: the vehicle's Money,
 * the Overview's per-category totals and Company Costs, the work order's cost.
 * The one list that shows it is the vehicle's own Money, where the part
 * appears once, at the store's average.
 *
 * The month: 10 filters received at 5 000 (an invoice of 50 000, posted, on no
 * vehicle), a fuel expense of 3 000 on the truck with no receipt, and 2
 * filters issued to the truck's open work order (10 000).
 */
describe("reads over an allocation entry", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let technician: Actor;
  let truck: string;
  let workOrderId: string;
  let itemId: string;
  const invoiceId = randomUUID();
  const fuelId = randomUUID();
  const issue = { movementId: randomUUID(), entryId: randomUUID() };
  const back = { movementId: randomUUID(), entryId: randomUUID() };
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    truck = await seedAsset(ctx.app, director.token, { assetCode: "LT-420" });

    itemId = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: itemId, name: "Filtre à huile", unit: "PIECE" });
    await api.ok(director.token, "receive-stock", {
      movementId: randomUUID(),
      entryId: invoiceId,
      itemId,
      branchCode: "DLA",
      quantity: 10,
      unitPriceMinor: 5_000,
      economicDate: today,
      supplierName: "Auto Pièces Akwa",
      paymentMethod: "CASH",
    });
    await api.ok(director.token, "record-expense", {
      entryId: fuelId,
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate: today,
      amountMinor: 3_000,
      paymentMethod: "CASH",
      postings: [{ assetId: truck, amountMinor: 3_000 }],
    });
    workOrderId = randomUUID();
    await api.ok(technician.token, "create-work-order", {
      workOrderId,
      assetId: truck,
      description: "Vidange",
      expectedCostMinor: 0,
    });
    await api.ok(technician.token, "issue-stock", {
      ...issue,
      itemId,
      quantity: 2,
      economicDate: today,
      workOrderId,
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function read<T>(url: string, token = director.token): Promise<T> {
    const reply = await api.get(token, url);
    expect(reply.status, `${url} ${JSON.stringify(reply.body)}`).toBe(200);
    return reply.body as T;
  }

  interface EntryList {
    entries: Array<{ id: string; assetShareMinor: number | null; stockMovement?: unknown; evidence: { state: string } }>;
  }

  it("Money's entry list leaves the allocation out", async () => {
    const body = await read<EntryList>("/v1/finance/entries?status=LEDGER");
    const ids = body.entries.map((entry) => entry.id);
    expect(ids).toContain(invoiceId);
    expect(ids).toContain(fuelId);
    expect(ids).not.toContain(issue.entryId);
  });

  it("Money › By supplier leaves the allocation out: it pays no supplier", async () => {
    // The receipt's invoice (50 000) and the fuel (3 000) name no supplier
    // from the list; the allocation (0) would add a third line to that row.
    const body = await read<{
      rows: Array<{ supplier: unknown; amountMinor: number; entryCount: number }>;
      totalMinor: number;
    }>(`/v1/finance/supplier-spend?month=${month}`);
    expect(body.rows).toEqual([{ supplier: null, amountMinor: 53_000, entryCount: 2 }]);
    expect(body.totalMinor).toBe(53_000);
    // The row opens Money filtered by NONE; even on the truck's Money, which
    // lists its allocations, the drill-down shows only money paid.
    for (const query of ["supplier=NONE", `supplier=NONE&assetId=${truck}`]) {
      const ids = (await read<EntryList>(`/v1/finance/entries?status=LEDGER&${query}`)).entries.map(
        (entry) => entry.id,
      );
      expect(ids, query).toContain(fuelId);
      expect(ids, query).not.toContain(issue.entryId);
    }
  });

  it("the vehicle's Money lists the part once, at the store's average, with the part and quantity", async () => {
    const body = await read<EntryList>(`/v1/finance/entries?status=LEDGER&assetId=${truck}`);
    const parts = body.entries.find((entry) => entry.id === issue.entryId);
    expect(parts).toMatchObject({
      assetShareMinor: 10_000,
      amountMinor: 0,
      category: { code: "PARTS" },
      stockMovement: { id: issue.movementId, kind: "ISSUE", itemName: "Filtre à huile", quantity: 2 },
      // It moved no money: no receipt is waited for.
      evidence: { state: "NOT_EXPECTED" },
    });
    // The receipt's invoice is on no vehicle: the truck shows the part once.
    expect(body.entries.map((entry) => entry.id)).not.toContain(invoiceId);
    // Under the "missing receipt" chip, only the fuel.
    const missing = await read<EntryList>(`/v1/finance/entries?evidence=MISSING&assetId=${truck}`);
    expect(missing.entries.map((entry) => entry.id)).toEqual([fuelId]);
  });

  it("the vehicle's money sums take the part in, once, under Parts", async () => {
    const body = await read<{
      posted: { expenseMinor: number };
      byCategory: Array<{ code: string; expenseMinor: number }>;
      evidenceMissing: { postedCount: number };
    }>(`/v1/assets/${truck}/finance?periodCode=${month}`);
    expect(body.posted.expenseMinor).toBe(13_000);
    expect(body.byCategory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "PARTS", expenseMinor: 10_000 }),
        expect.objectContaining({ code: "FUEL", expenseMinor: 3_000 }),
      ]),
    );
    expect(body.byCategory.map((row) => row.code)).not.toContain("STOCK_PURCHASE");
    expect(body.evidenceMissing.postedCount).toBe(1);
  });

  it("the Overview's totals are unchanged, its categories move the cost, its entry count leaves the allocation out", async () => {
    const body = await read<{
      period: { expenseMinor: number };
      expensesByCategory: Array<{ code: string; period: { expenseMinor: number; companyCostMinor: number } }>;
      companyProfit: { period: { companyCostsMinor: number } } | null;
      vehicles: Array<{ assetId: string; expenseMinor: number }> | null;
      counted: { postedEntries: number };
      notCounted: { missingReceipt: { count: number } };
    }>("/v1/finance/overview?range=THIS_MONTH");
    // The money was spent once, at the receipt.
    expect(body.period.expenseMinor).toBe(53_000);
    const category = (code: string) => body.expensesByCategory.find((row) => row.code === code)?.period;
    // Company Costs show only what is still in the store.
    expect(category("STOCK_PURCHASE")).toEqual({ expenseMinor: 40_000, companyCostMinor: 40_000 });
    expect(category("PARTS")).toEqual({ expenseMinor: 10_000, companyCostMinor: 0 });
    expect(body.companyProfit?.period.companyCostsMinor).toBe(40_000);
    expect(body.vehicles?.find((vehicle) => vehicle.assetId === truck)?.expenseMinor).toBe(13_000);
    expect(body.counted.postedEntries).toBe(2);
    // The invoice and the fuel wait for their paper; the allocation never does.
    expect(body.notCounted.missingReceipt.count).toBe(2);
  });

  it("Home's money card counts the receipts still missing, never an allocation", async () => {
    const body = await read<{ missingReceipt: { count: number } }>("/v1/finance/summary");
    expect(body.missingReceipt.count).toBe(2);
  });

  it("the months count the money that moved, not the allocation", async () => {
    const body = await read<{ periods: Array<{ periodCode: string; entryCount: number }> }>("/v1/finance/periods");
    expect(body.periods.find((period) => period.periodCode === month)?.entryCount).toBe(2);
  });

  it("the approval queue never lists an allocation", async () => {
    const body = await read<{ entries: Array<{ id: string }>; total: number }>("/v1/finance/approvals");
    expect(body.entries.map((entry) => entry.id)).not.toContain(issue.entryId);
  });

  it("the export leaves the allocation out, even from the vehicle's Money", async () => {
    const [allocation] = await ctx.db
      .select({ entryNumber: financialEntries.entryNumber })
      .from(financialEntries)
      .where(eq(financialEntries.id, issue.entryId));
    const [fuel] = await ctx.db
      .select({ entryNumber: financialEntries.entryNumber })
      .from(financialEntries)
      .where(eq(financialEntries.id, fuelId));
    for (const query of ["status=LEDGER", `status=LEDGER&assetId=${truck}`]) {
      const response = await ctx.app.inject({
        method: "GET",
        url: `/v1/finance/entries/export?${query}`,
        headers: { authorization: `Bearer ${director.token}` },
      });
      expect(response.statusCode, query).toBe(200);
      const files = unzipSync(new Uint8Array(response.rawPayload));
      const text = Object.values(files)
        .map((file) => strFromU8(file))
        .join("\n");
      expect(text, query).toContain(fuel!.entryNumber);
      expect(text, query).not.toContain(allocation!.entryNumber);
    }
  });

  it("the work order's cost takes the issued parts in", async () => {
    const body = await read<{ costLines: Array<{ entryId: string; amountMinor: number }> }>(
      `/v1/work-orders/${workOrderId}`,
    );
    expect(body.costLines).toEqual([expect.objectContaining({ entryId: issue.entryId, amountMinor: 10_000 })]);
  });

  it("the part's history shows the issue with its work order and vehicle, then the return", async () => {
    await api.ok(technician.token, "return-stock", {
      ...back,
      issueMovementId: issue.movementId,
      quantity: 1,
      economicDate: today,
    });
    const body = await read<{ items: Array<Record<string, unknown>> }>(`/v1/inventory-items/${itemId}/movements`);
    const issued = body.items.find((row) => row.id === issue.movementId);
    expect(issued).toMatchObject({
      kind: "ISSUE",
      quantity: -2,
      valueMinor: -10_000,
      asset: { id: truck, assetCode: "LT-420" },
      workOrder: { id: workOrderId, number: expect.any(Number) },
      returnedQuantity: 1,
      reversedByMovementId: null,
    });
    expect(body.items.find((row) => row.id === back.movementId)).toMatchObject({
      kind: "RETURN",
      quantity: 1,
      valueMinor: 5_000,
      reversesMovementId: issue.movementId,
      asset: { id: truck },
      workOrder: { id: workOrderId },
      returnedQuantity: null,
    });
    const receipt = body.items.find((row) => row.kind === "RECEIPT");
    expect(receipt).toMatchObject({ asset: null, workOrder: null, returnedQuantity: null });

    // The vehicle's Money nets the return: one part out, at 5 000.
    const finance = await read<{ byCategory: Array<{ code: string; expenseMinor: number }> }>(
      `/v1/assets/${truck}/finance?periodCode=${month}`,
    );
    expect(finance.byCategory.find((row) => row.code === "PARTS")?.expenseMinor).toBe(5_000);
  });

  it("the part's history splits into receipts and issues, and the part shows its balance per store", async () => {
    const kinds = async (group: string) =>
      (
        await read<{ items: Array<{ kind: string }> }>(
          `/v1/inventory-items/${itemId}/movements?group=${group}`,
          technician.token,
        )
      ).items.map((row) => row.kind);
    expect(await kinds("RECEIPTS")).toEqual(["RECEIPT"]);
    expect((await kinds("ISSUES")).sort()).toEqual(["ISSUE", "RETURN"]);
    const part = await read<{ onHand: Array<{ locationName: string; quantity: number }> }>(
      `/v1/inventory-items/${itemId}`,
      technician.token,
    );
    expect(part.onHand).toEqual([expect.objectContaining({ locationName: "Magasin principal", branchCode: expect.any(String), quantity: 9 })]);
    // The list a part is picked from says it too, for the stores of the reader's branches only.
    const listed = async (token: string) =>
      (await read<{ items: Array<{ id: string; onHand: unknown }> }>("/v1/inventory-items", token)).items.find((row) => row.id === itemId)?.onHand;
    expect(await listed(technician.token)).toEqual([{ branchCode: expect.any(String), quantity: 9 }]);
    const elsewhere = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [] });
    expect(await listed(elsewhere.token)).toEqual([]);
  });

  it("the work order's parts from the store list each issue with what came back", async () => {
    const body = await read<{ items: Array<Record<string, unknown>> }>(
      `/v1/stock/issues?workOrderId=${workOrderId}`,
      technician.token,
    );
    expect(body.items).toEqual([
      expect.objectContaining({
        id: issue.movementId,
        item: { id: itemId, name: "Filtre à huile", unit: "PIECE" },
        quantity: -2,
        returnedQuantity: 1,
      }),
    ]);
    const bad = await api.get(technician.token, "/v1/stock/issues");
    expect(bad.status).toBe(400);
  });

  it("sends unit price, value and the invoice amount to Direction, the Administrateur and Finance only (#834)", async () => {
    const admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    const finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    const history = (token: string) =>
      read<{ items: Array<{ kind: string; unitPriceMinor: number | null; valueMinor: number | null }> }>(
        `/v1/inventory-items/${itemId}/movements`,
        token,
      );
    const detail = (token: string, id: string) =>
      read<{ unitPriceMinor: number | null; valueMinor: number | null; entry: { amountMinor: number | null } | null }>(
        `/v1/stock/movements/${id}`,
        token,
      );
    const issues = (token: string) =>
      read<{ items: Array<{ valueMinor: number | null; unitPriceMinor: number | null }> }>(
        `/v1/stock/issues?workOrderId=${workOrderId}`,
        token,
      );
    const receipt = (
      await read<{ items: Array<{ id: string; kind: string }> }>(`/v1/inventory-items/${itemId}/movements`)
    ).items.find((row) => row.kind === "RECEIPT")!;

    for (const [role, actor] of [
      ["DIRECTOR", director],
      ["ADMIN", admin],
      ["FINANCE", finance],
    ] as const) {
      const rows = (await history(actor.token)).items;
      expect(rows.find((row) => row.kind === "RECEIPT"), role).toMatchObject({
        unitPriceMinor: 5_000,
        valueMinor: 50_000,
      });
      expect(rows.find((row) => row.kind === "ISSUE"), role).toMatchObject({ valueMinor: -10_000 });
      expect(await detail(actor.token, receipt.id), role).toMatchObject({
        unitPriceMinor: 5_000,
        valueMinor: 50_000,
        entry: { amountMinor: 50_000 },
      });
      expect((await issues(actor.token)).items, role).toEqual([
        expect.objectContaining({ valueMinor: -10_000, unitPriceMinor: null }),
      ]);
    }

    // The Technicien gets the same rows, by count: no price, value or amount.
    const rows = (await history(technician.token)).items;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row, row.kind).toMatchObject({ unitPriceMinor: null, valueMinor: null });
    }
    const technicianDetail = await detail(technician.token, receipt.id);
    expect(technicianDetail).toMatchObject({ unitPriceMinor: null, valueMinor: null, entry: { amountMinor: null } });
    const issueDetail = await detail(technician.token, issue.movementId);
    expect(issueDetail).toMatchObject({ valueMinor: null });
    expect(JSON.stringify(technicianDetail)).not.toContain("50000");
    expect((await issues(technician.token)).items).toEqual([
      expect.objectContaining({ id: issue.movementId, quantity: -2, valueMinor: null, unitPriceMinor: null }),
    ]);
  });
});
