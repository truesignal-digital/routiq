import { randomUUID } from "node:crypto";
import { todoResponse, type TodoCode, type TodoRow } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { currentBusinessDate } from "./business-date.js";

/** Above the default limit of 100 000, so the work order waits. */
const ABOVE_LIMIT = 400_000;

/**
 * What waits outside Money (#877): work orders, finished repairs, purchase
 * orders, transfers and store counts for whoever may decide them, then the
 * repair, the delivery or the transfer for whoever carries on with it.
 */
describe("GET /v1/todo, the decisions and the work outside Money", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let doualaId: string;
  let director: Actor;
  let admin: Actor;
  let yaoundeAdmin: Actor;
  let technician: Actor;
  let finance: Actor;
  let truck: string;
  let yaoundeTruck: string;
  const tyre = randomUUID();
  const supplierId = randomUUID();
  const today = currentBusinessDate(new Date(), "Africa/Douala");

  const rowsOf = async (actor: Actor, code: TodoCode, query = ""): Promise<TodoRow[]> => {
    const response = await api.get(actor.token, `/v1/todo${query}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return todoResponse.parse(response.body).rows.filter((row) => row.code === code);
  };

  async function askWorkOrder(who: Actor, assetId: string, description: string, expectedCostMinor = ABOVE_LIMIT) {
    const workOrderId = randomUUID();
    const reply = await api.ok(who.token, "create-work-order", { workOrderId, assetId, description, expectedCostMinor });
    return { workOrderId, status: reply.recordStatus };
  }

  async function order(who: Actor, unitPriceMinor: number) {
    const ids = { orderId: randomUUID(), revisionId: randomUUID() };
    await api.ok(who.token, "submit-purchase-order", {
      ...ids,
      branchCode: "DLA",
      supplierId,
      lines: [{ lineKey: randomUUID(), itemId: tyre, quantity: 2, unitPriceMinor }],
    });
    return ids;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    doualaId = seeded.branch.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    yaoundeAdmin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    truck = await seedAsset(ctx.app, director.token, { assetCode: "VH003" });
    yaoundeTruck = await seedAsset(ctx.app, director.token, { assetCode: "VH009", branchCode: "YDE" });
    await api.ok(admin.token, "create-inventory-item", { id: tyre, name: "Pneu 315/80 R22.5", unit: "PIECE" });
    await api.ok(admin.token, "record-opening-stock", {
      movementId: randomUUID(),
      itemId: tyre,
      branchCode: "DLA",
      quantity: 6,
      unitPriceMinor: 150_000,
      economicDate: today,
    });
    await api.ok(admin.token, "register-supplier", { supplierId, displayName: "Pneus du Wouri", kind: "PARTS_SELLER" });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("names the one work order above the limit and opens it, and leaves out one below it", async () => {
    expect((await askWorkOrder(technician, truck, "Vidange", 45_000)).status).toBe("APPROVED");
    const { workOrderId, status } = await askWorkOrder(technician, truck, "Embrayage");
    expect(status).toBe("SUBMITTED");
    expect(await rowsOf(admin, "WORK_ORDERS_TO_APPROVE")).toEqual([
      {
        code: "WORK_ORDERS_TO_APPROVE",
        severity: "WARNING",
        link: { kind: "work_order", id: workOrderId, number: null },
        asset: { id: truck, assetCode: "VH003" },
        branchId: doualaId,
        since: expect.any(String),
        params: { count: 1, days: 0, description: "Embrayage", currency: "XAF", amountMinor: ABOVE_LIMIT },
      },
    ]);
  });

  it("counts several, adds up their amounts and opens the list; never the caller's own", async () => {
    await askWorkOrder(admin, truck, "Boîte de vitesses", 600_000);
    const [seenByDirector] = await rowsOf(director, "WORK_ORDERS_TO_APPROVE");
    expect(seenByDirector).toMatchObject({
      link: { kind: "work_orders_to_approve", id: null },
      asset: null,
      params: { count: 2, amountMinor: ABOVE_LIMIT + 600_000 },
    });
    // Asked for by the Administrateur themselves: only the Technicien's waits for them.
    expect((await rowsOf(admin, "WORK_ORDERS_TO_APPROVE"))[0]).toMatchObject({ params: { count: 1, description: "Embrayage" } });
  });

  it("goes only to the branches and roles that decide", async () => {
    await askWorkOrder(technician, yaoundeTruck, "Suspension");
    expect(await rowsOf(yaoundeAdmin, "WORK_ORDERS_TO_APPROVE")).toMatchObject([
      { asset: { assetCode: "VH009" }, params: { count: 1, description: "Suspension" } },
    ]);
    for (const actor of [technician, finance]) expect(await rowsOf(actor, "WORK_ORDERS_TO_APPROVE")).toEqual([]);
  });

  it("keeps a decision when a truck's other things to do fold into one", async () => {
    for (const [description, safetyCritical] of [
      ["Freins qui lâchent", true],
      ["Rétroviseur cassé", false],
    ] as const) {
      await api.ok(technician.token, "report-issue", { issueId: randomUUID(), assetId: yaoundeTruck, description, safetyCritical });
    }
    const codes = async (query: string) =>
      todoResponse.parse((await api.get(yaoundeAdmin.token, `/v1/todo${query}`)).body).rows.map((row) => row.code);
    expect(await codes("")).toEqual(["VEHICLE_GROUNDED", "ISSUE_UNPLANNED", "WORK_ORDERS_TO_APPROVE"]);
    expect(await codes("?oneRowPerVehicle=true")).toEqual(["VEHICLE_GROUNDED", "ISSUE_UNPLANNED", "WORK_ORDERS_TO_APPROVE"]);
  });

  it("asks for a yes on a finished repair, except from who finished it", async () => {
    await api.ok(director.token, "update-approval-threshold", { commandType: "complete-work-order", amountMaxMinor: 50_000 });
    const { workOrderId } = await askWorkOrder(technician, truck, "Radiateur");
    await api.ok(admin.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });
    const finish = await api.ok(
      admin.token,
      "complete-work-order",
      { workOrderId, actualCostMinor: 1_420_000, summary: "Radiateur remplacé" },
      { expectedVersion: 2 },
    );
    expect(finish.recordStatus).toBe("COMPLETION_SUBMITTED");
    expect(await rowsOf(director, "REPAIRS_TO_APPROVE")).toMatchObject([
      { link: { kind: "work_order", id: workOrderId }, asset: { assetCode: "VH003" }, params: { count: 1, description: "Radiateur" } },
    ]);
    expect(await rowsOf(admin, "REPAIRS_TO_APPROVE")).toEqual([]);
  });

  it("names one purchase order by its supplier, and adds several up", async () => {
    const { orderId } = await order(technician, 125_000);
    expect(await rowsOf(director, "PURCHASE_ORDERS_TO_APPROVE")).toMatchObject([
      {
        link: { kind: "purchase_order", id: orderId },
        params: { count: 1, supplierName: "Pneus du Wouri", amountMinor: 250_000, currency: "XAF" },
      },
    ]);
    await order(technician, 100_000);
    const [several] = await rowsOf(director, "PURCHASE_ORDERS_TO_APPROVE");
    expect(several).toMatchObject({ link: { kind: "purchase_orders", id: null }, params: { count: 2, amountMinor: 450_000 } });
    expect(several!.params.supplierName).toBeUndefined();
  });

  it("asks a colleague about the Director's own order, and the Director only when there is none", async () => {
    const alone = await seedWorkspace(ctx.db);
    await setModule(ctx.db, alone.workspace.id, "INVENTORY", true);
    await setModule(ctx.db, alone.workspace.id, "PURCHASING", true);
    const owner = await seedActor(ctx.db, { workspaceId: alone.workspace.id, role: "DIRECTOR" });
    const item = randomUUID();
    await api.ok(owner.token, "create-inventory-item", { id: item, name: "Filtre à huile", unit: "PIECE" });
    const supplier = randomUUID();
    await api.ok(owner.token, "register-supplier", { supplierId: supplier, displayName: "Garage Akwa", kind: "PARTS_SELLER" });
    const orderId = randomUUID();
    await api.ok(owner.token, "submit-purchase-order", {
      orderId,
      revisionId: randomUUID(),
      branchCode: "DLA",
      supplierId: supplier,
      lines: [{ lineKey: randomUUID(), itemId: item, quantity: 1, unitPriceMinor: 5_000 }],
    });
    expect(await rowsOf(owner, "PURCHASE_ORDERS_TO_APPROVE")).toHaveLength(1);

    const colleague = await seedActor(ctx.db, { workspaceId: alone.workspace.id, role: "ADMIN" });
    expect(await rowsOf(owner, "PURCHASE_ORDERS_TO_APPROVE")).toEqual([]);
    expect(await rowsOf(colleague, "PURCHASE_ORDERS_TO_APPROVE")).toMatchObject([
      { link: { kind: "purchase_order", id: orderId } },
    ]);
  });

  it("names a transfer by its two branches, and not to who asked for it", async () => {
    const transferId = randomUUID();
    await api.ok(admin.token, "submit-transfer-order", {
      transferId,
      sourceBranchCode: "DLA",
      destinationBranchCode: "YDE",
      lines: [{ lineKey: randomUUID(), itemId: tyre, quantity: 2 }],
    });
    expect(await rowsOf(director, "TRANSFERS_TO_APPROVE")).toMatchObject([
      { link: { kind: "transfer_order", id: transferId }, params: { count: 1, fromBranch: expect.any(String), toBranch: "Yaoundé" } },
    ]);
    expect(await rowsOf(admin, "TRANSFERS_TO_APPROVE")).toEqual([]);
  });

  it("sends a technician's count to the Administrator, and not to the Director", async () => {
    await api.ok(technician.token, "count-stock", {
      countId: randomUUID(),
      itemId: tyre,
      branchCode: "DLA",
      countedQuantity: 5,
      reasonCode: "LOST",
    });
    expect(await rowsOf(admin, "COUNTS_TO_APPROVE")).toMatchObject([
      { link: { kind: "stock_counts", id: null }, params: { count: 1, itemName: "Pneu 315/80 R22.5" } },
    ]);
    expect(await rowsOf(director, "COUNTS_TO_APPROVE")).toEqual([]);

    // The stock moves: that count can no longer be approved, and the row says so.
    await api.ok(technician.token, "issue-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId: tyre,
      quantity: 1,
      economicDate: today,
      assetId: truck,
    });
    expect(await rowsOf(admin, "COUNTS_TO_APPROVE")).toEqual([]);
    expect(await rowsOf(admin, "COUNTS_TO_REDO")).toMatchObject([
      { link: { kind: "stock_counts", id: null }, params: { count: 1, itemName: "Pneu 315/80 R22.5" } },
    ]);
    for (const actor of [director, technician]) expect(await rowsOf(actor, "COUNTS_TO_REDO")).toEqual([]);
  });

  it("asks the workshop for an approved repair, and again when the finished one is sent back", async () => {
    const [asked] = await rowsOf(yaoundeAdmin, "WORK_ORDERS_TO_APPROVE");
    const workOrderId = asked!.link.id!;
    expect(await rowsOf(yaoundeAdmin, "REPAIRS_TO_FINISH")).toEqual([]);
    await api.ok(yaoundeAdmin.token, "approve-work-order", { workOrderId }, { expectedVersion: 1 });
    const [toDo] = await rowsOf(yaoundeAdmin, "REPAIRS_TO_FINISH");
    expect(toDo).toMatchObject({
      severity: "INFO",
      link: { kind: "work_order", id: workOrderId },
      asset: { assetCode: "VH009" },
      params: { count: 1, description: "Suspension" },
    });
    expect(toDo!.since > asked!.since).toBe(true);

    await api.ok(
      yaoundeAdmin.token,
      "complete-work-order",
      { workOrderId, actualCostMinor: 380_000, summary: "Lames changées" },
      { expectedVersion: 2 },
    );
    expect(await rowsOf(yaoundeAdmin, "REPAIRS_TO_FINISH")).toEqual([]);
    await api.ok(
      director.token,
      "reject-work-order-completion",
      { workOrderId, reason: "Une lame manque" },
      { expectedVersion: 3 },
    );
    const [again] = await rowsOf(yaoundeAdmin, "REPAIRS_TO_FINISH");
    expect(again).toMatchObject({ link: { id: workOrderId } });
    expect(again!.since > toDo!.since).toBe(true);

    const [several] = await rowsOf(technician, "REPAIRS_TO_FINISH");
    expect(several).toMatchObject({ link: { kind: "work_orders_to_finish", id: null } });
    expect(several!.params.assetCodes).toContain("VH009");
    expect(new Set(several!.params.assetCodes).size).toBe(several!.params.assetCodes!.length);
    for (const actor of [director, finance]) expect(await rowsOf(actor, "REPAIRS_TO_FINISH")).toEqual([]);
    // Off the road already, and its row asks for the same repair: once is enough.
    expect(await rowsOf(yaoundeAdmin, "VEHICLE_GROUNDED", "?oneRowPerVehicle=true")).toHaveLength(1);
    expect(await rowsOf(yaoundeAdmin, "REPAIRS_TO_FINISH", "?oneRowPerVehicle=true")).toEqual([]);
  });

  it("asks the store for a delivery to receive, and for a refused order to correct", async () => {
    const agreed = await order(technician, 90_000);
    const refused = await order(technician, 300_000);
    await api.ok(admin.token, "approve-purchase-order", agreed, { expectedVersion: 1 });
    await api.ok(admin.token, "reject-purchase-order", { ...refused, reason: "Trop cher" }, { expectedVersion: 1 });
    for (const [code, orderId] of [
      ["DELIVERIES_TO_RECEIVE", agreed.orderId],
      ["ORDERS_TO_CORRECT", refused.orderId],
    ] as const) {
      const [row] = await rowsOf(technician, code);
      expect(row).toMatchObject({
        link: { kind: "purchase_order", id: orderId },
        params: { count: 1, supplierName: "Pneus du Wouri" },
      });
      // Pieces to count or a refusal to read: the amount is not the question.
      expect(row!.params.amountMinor).toBeUndefined();
      expect(await rowsOf(director, code)).toEqual([]);
      expect(await rowsOf(yaoundeAdmin, code)).toEqual([]);
    }
  });

  it("follows a transfer from the store that sends to the one that receives, then to who settles what is missing", async () => {
    const lineKey = randomUUID();
    const transferId = randomUUID();
    await api.ok(technician.token, "submit-transfer-order", {
      transferId,
      sourceBranchCode: "DLA",
      destinationBranchCode: "YDE",
      lines: [{ lineKey, itemId: tyre, quantity: 2 }],
    });
    await api.ok(admin.token, "approve-transfer-order", { transferId }, { expectedVersion: 1 });
    const here = { kind: "transfer_order", id: transferId };
    const units = (quantity: number) => ({
      transferId,
      economicDate: today,
      lines: [{ lineKey, movementId: randomUUID(), quantity }],
    });
    expect(await rowsOf(technician, "TRANSFERS_TO_SEND")).toMatchObject([
      { link: here, params: { count: 1, toBranch: "Yaoundé" } },
    ]);
    // Yaoundé waits for it and cannot send it.
    expect(await rowsOf(yaoundeAdmin, "TRANSFERS_TO_SEND")).toEqual([]);

    await api.ok(technician.token, "dispatch-transfer", units(2));
    expect(await rowsOf(technician, "TRANSFERS_TO_SEND")).toEqual([]);
    expect(await rowsOf(technician, "TRANSFERS_TO_RECEIVE")).toEqual([]);
    expect(await rowsOf(yaoundeAdmin, "TRANSFERS_TO_RECEIVE")).toMatchObject([{ link: here, params: { toBranch: "Yaoundé" } }]);

    await api.ok(yaoundeAdmin.token, "confirm-transfer-arrival", {
      ...units(1),
      confirmationId: randomUUID(),
      sourceEntryId: randomUUID(),
      destinationEntryId: randomUUID(),
    });
    expect(await rowsOf(director, "TRANSFERS_TO_SETTLE")).toMatchObject([{ severity: "WARNING", link: here }]);
    expect(await rowsOf(technician, "TRANSFERS_TO_SETTLE")).toEqual([]);
  });

  /** A technician reads no entry, so a refusal used to reach them nowhere (#876). */
  describe("money the caller recorded that was refused", () => {
    const refusedCost = async (who: Actor, posting: { workOrderId?: string }, amountMinor: number, description?: string) => {
      const entryId = randomUUID();
      const sent = await api.ok(who.token, "record-expense", {
        entryId,
        branchCode: "DLA",
        categoryCode: "REPAIRS",
        economicDate: today,
        amountMinor,
        paymentMethod: "CASH",
        ...(description === undefined ? {} : { description }),
        postings: [{ ...posting, amountMinor }],
      });
      expect(sent.recordStatus).toBe("SUBMITTED");
      await api.ok(director.token, "reject-entry", { entryId, reason: "Reçu illisible" }, { expectedVersion: sent.rowVersion });
      return entryId;
    };

    it("sends a technician to the repair, one row per repair, and stays when the vehicle's rows fold", async () => {
      const { workOrderId } = await askWorkOrder(technician, truck, "Alternateur", 45_000);
      const other = await askWorkOrder(technician, truck, "Démarreur", 45_000);
      await refusedCost(technician, { workOrderId }, 150_000, "Alternateur neuf");
      const row = {
        severity: "WARNING",
        link: { kind: "work_order", id: workOrderId, number: null },
        asset: { id: truck, assetCode: "VH003" },
        params: { count: 1, amountMinor: 150_000, description: "Alternateur neuf" },
      };
      for (const query of ["", "?oneRowPerVehicle=true", "?oneRowPerVehicle=true&about=repairs"]) {
        expect(await rowsOf(technician, "COSTS_REFUSED", query), query).toMatchObject([row]);
      }
      expect(await rowsOf(technician, "ENTRIES_REFUSED")).toEqual([]);
      for (const actor of [director, admin, finance]) expect(await rowsOf(actor, "COSTS_REFUSED")).toEqual([]);

      await refusedCost(technician, { workOrderId }, 160_000);
      await refusedCost(technician, { workOrderId: other.workOrderId }, 170_000);
      const rows = await rowsOf(technician, "COSTS_REFUSED");
      expect(rows.map((each) => [each.link.id, each.params.count, each.params.amountMinor])).toEqual(
        expect.arrayContaining([
          [workOrderId, 2, 310_000],
          [other.workOrderId, 1, 170_000],
        ]),
      );
      expect(rows).toHaveLength(2);
    });

    it("sends whoever reads entries to the entry, and only its maker, until they record it again", async () => {
      const entryId = await refusedCost(finance, {}, 130_000);
      expect(await rowsOf(finance, "ENTRIES_REFUSED")).toMatchObject([
        {
          link: { kind: "financial_entry", id: entryId },
          asset: null,
          params: { count: 1, amountMinor: 130_000, categoryLabelEn: expect.any(String) },
        },
      ]);
      expect(await rowsOf(admin, "ENTRIES_REFUSED")).toEqual([]);
      await api.ok(finance.token, "record-expense", {
        entryId: randomUUID(),
        branchCode: "DLA",
        categoryCode: "REPAIRS",
        economicDate: today,
        amountMinor: 130_000,
        paymentMethod: "CASH",
        postings: [{ amountMinor: 130_000 }],
      });
      expect(await rowsOf(finance, "ENTRIES_REFUSED")).toEqual([]);
    });
  });

  it("does not let a repair under way or another problem hide a problem nobody planned", async () => {
    const van = await seedAsset(ctx.app, director.token, { assetCode: "VH012" });
    const issues = [randomUUID(), randomUUID()];
    for (const [index, issueId] of issues.entries()) {
      await api.ok(technician.token, "report-issue", {
        issueId,
        assetId: van,
        description: index === 0 ? "Freins qui lâchent" : "Rétroviseur cassé",
        safetyCritical: index === 0,
      });
    }
    const codes = async () =>
      todoResponse
        .parse((await api.get(admin.token, "/v1/todo?oneRowPerVehicle=true")).body)
        .rows.filter((row) => row.asset?.id === van)
        .map((row) => row.code);
    // The stopped truck's own row speaks for the brakes, and never for the mirror.
    expect(await codes()).toEqual(["VEHICLE_GROUNDED", "ISSUE_UNPLANNED"]);
    await api.ok(technician.token, "report-issue", {
      issueId: randomUUID(),
      assetId: van,
      description: "Garde-boue fendu",
      safetyCritical: false,
    });
    expect(await codes()).toEqual(["VEHICLE_GROUNDED", "ISSUE_UNPLANNED", "ISSUE_UNPLANNED"]);
    await api.ok(technician.token, "create-work-order", {
      workOrderId: randomUUID(),
      assetId: van,
      issueId: issues[0],
      description: "Freins",
      expectedCostMinor: 45_000,
    });
    expect(await codes()).toEqual(["VEHICLE_GROUNDED", "ISSUE_UNPLANNED", "ISSUE_UNPLANNED"]);
  });

  it("drops a module's rows while it is off", async () => {
    await setModule(ctx.db, workspaceId, "PURCHASING", false);
    expect(await rowsOf(director, "PURCHASE_ORDERS_TO_APPROVE")).toEqual([]);
    expect(await rowsOf(director, "TRANSFERS_TO_APPROVE")).toHaveLength(1);
    await setModule(ctx.db, workspaceId, "INVENTORY", false);
    expect(await rowsOf(director, "TRANSFERS_TO_APPROVE")).toEqual([]);
    expect(await rowsOf(director, "WORK_ORDERS_TO_APPROVE")).toHaveLength(1);
  });
});
