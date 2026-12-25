import { randomUUID } from "node:crypto";
import {
  financeOverviewResponse,
  financeTraceResponse,
  type FinanceOverviewResponse,
  type FinanceTracePart,
  type FinanceTraceResponse,
  type FinancialEntryListResponse,
  type Role,
} from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { currentBusinessDate } from "./business-date.js";

type Posting = { assetId?: string; amountMinor: number };

/**
 * "See how we got this": two branches, three trucks, company costs, revenue on
 * no truck, a receipt split over two trucks, a cancelled expense, one recorded
 * again with the right amount, one refused and one still waiting. Each level is
 * checked against the figure above it and against the page's own read.
 */
describe("GET /v1/finance/trace", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let doualaId: string;
  let yaoundeId: string;
  const actors = {} as Record<Role, Actor>;
  const trucks = { t1: "", t2: "", t3: "" };
  const entries = { split: "", cancelled: "", mistaken: "", corrected: "", refused: "", waiting: "" };
  const today = currentBusinessDate(new Date(), "Africa/Douala");
  const from = `${today.slice(0, 7)}-01`;
  const window = `from=${from}&to=${today}`;

  async function record(
    actor: Actor,
    direction: "REVENUE" | "EXPENSE",
    branchCode: string,
    categoryCode: string,
    postings: Posting[],
    extra: Record<string, unknown> = {},
  ) {
    const entryId = randomUUID();
    const reply = await api.ok(actor.token, direction === "REVENUE" ? "record-revenue" : "record-expense", {
      entryId,
      branchCode,
      categoryCode,
      economicDate: from,
      amountMinor: postings.reduce((sum, posting) => sum + posting.amountMinor, 0),
      paymentMethod: "CASH",
      postings,
      ...extra,
    });
    return { entryId, ...reply };
  }

  async function trace(query: string, actor = actors.DIRECTOR): Promise<FinanceTraceResponse> {
    const reply = await api.get(actor.token, `/v1/finance/trace?${window}&${query}`);
    expect(reply.status, `${query} ${JSON.stringify(reply.body)}`).toBe(200);
    const body = financeTraceResponse.parse(reply.body);
    // The one promise of this read, whatever was asked.
    expect(body.parts.reduce((sum, part) => sum + part.amountMinor, 0), query).toBe(body.amountMinor);
    return body;
  }

  async function overview(query = "", actor = actors.DIRECTOR): Promise<FinanceOverviewResponse> {
    const reply = await api.get(actor.token, `/v1/finance/overview${query}`);
    expect(reply.status).toBe(200);
    return financeOverviewResponse.parse(reply.body);
  }

  const status = async (query: string, actor: Actor) =>
    (await api.get(actor.token, `/v1/finance/trace?${query}`)).status;

  const amounts = (parts: FinanceTracePart[]) =>
    parts.map((part) => {
      switch (part.kind) {
        case "DIRECTION":
          return [part.direction, part.amountMinor, part.entryCount];
        case "NO_VEHICLE":
          return [`NONE ${part.direction}`, part.amountMinor, part.entryCount];
        case "VEHICLE":
          return [part.vehicle.assetCode, part.amountMinor, part.entryCount];
        case "CATEGORY":
          return [part.category.code, part.amountMinor, part.entryCount];
        case "ENTRY":
          return [part.entryId, part.amountMinor];
        case "REST":
          return ["REST", part.amountMinor, part.entryCount];
      }
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    doualaId = seeded.branch.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    yaoundeId = yaounde!.id;
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    actors.DIRECTOR = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    actors.FINANCE = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    for (const role of ["ADMIN", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      actors[role] = await seedActor(ctx.db, { workspaceId, role, branchIds: [doualaId] });
    }
    for (const [key, assetCode, branchCode] of [
      ["t1", "T1", "DLA"],
      ["t2", "T2", "DLA"],
      ["t3", "T3", "YDE"],
    ] as const) {
      trucks[key] = randomUUID();
      await api.ok(actors.DIRECTOR.token, "register-asset", {
        assetId: trucks[key],
        assetCode,
        assetClassCode: "TRUCK",
        templateCode: "TRUCKING",
        branchCode,
      });
    }

    const { t1, t2, t3 } = trucks;
    const director = actors.DIRECTOR;
    await record(director, "REVENUE", "DLA", "FREIGHT_REVENUE", [{ assetId: t1, amountMinor: 500_000 }]);
    await record(director, "REVENUE", "DLA", "FREIGHT_REVENUE", [{ amountMinor: 40_000 }]);
    await record(director, "REVENUE", "YDE", "FREIGHT_REVENUE", [{ assetId: t3, amountMinor: 300_000 }]);
    await record(director, "EXPENSE", "DLA", "FUEL", [{ assetId: t1, amountMinor: 200_000 }]);
    const mistaken = await record(director, "EXPENSE", "DLA", "REPAIRS", [{ assetId: t2, amountMinor: 18_000 }]);
    entries.mistaken = mistaken.entryId;
    await api.ok(
      director.token,
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: mistaken.entryId, reasonCode: "WRONG_DETAILS" },
      { expectedVersion: mistaken.rowVersion },
      2,
    );
    entries.corrected = (await record(director, "EXPENSE", "DLA", "REPAIRS", [{ assetId: t2, amountMinor: 80_000 }])).entryId;
    await record(director, "EXPENSE", "DLA", "INSURANCE", [{ amountMinor: 60_000 }]);
    await record(director, "EXPENSE", "YDE", "FUEL", [{ assetId: t3, amountMinor: 100_000 }]);
    await record(director, "EXPENSE", "YDE", "INSURANCE", [{ amountMinor: 25_000 }]);
    entries.split = (
      await record(
        director,
        "EXPENSE",
        "DLA",
        "FUEL",
        [
          { assetId: t1, amountMinor: 10_000 },
          { assetId: t2, amountMinor: 20_000 },
        ],
        { description: "Gasoil Bonabéri", counterpartyName: "Tradex" },
      )
    ).entryId;
    const cancelled = await record(director, "EXPENSE", "DLA", "FUEL", [{ assetId: t2, amountMinor: 15_000 }]);
    entries.cancelled = cancelled.entryId;
    await api.ok(
      director.token,
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: cancelled.entryId, reasonCode: "ENTERED_TWICE" },
      { expectedVersion: cancelled.rowVersion },
      2,
    );
    const refused = await record(actors.FINANCE, "EXPENSE", "DLA", "FUEL", [{ assetId: t1, amountMinor: 250_000 }]);
    entries.refused = refused.entryId;
    await api.ok(
      director.token,
      "reject-entry",
      { entryId: refused.entryId, reason: "Bon de carburant absent" },
      { expectedVersion: refused.rowVersion },
    );
    const waiting = await record(actors.FINANCE, "EXPENSE", "DLA", "FUEL", [{ assetId: t1, amountMinor: 300_000 }]);
    expect(waiting.recordStatus).toBe("SUBMITTED");
    entries.waiting = waiting.entryId;
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("splits the profit into revenue and expenses, equal to the page's figures", async () => {
    const body = await trace("of=PROFIT");
    const page = await overview();
    expect(body).toMatchObject({ level: "DIRECTIONS", amountMinor: 345_000, entryCount: 11, vehicle: null, category: null });
    expect(body.amountMinor).toBe(page.period.profitMinor);
    expect(amounts(body.parts)).toEqual([
      ["REVENUE", page.period.revenueMinor, 3],
      ["EXPENSE", -page.period.expenseMinor!, 8],
    ]);
  });

  it("splits the expenses by category, as the page does", async () => {
    const body = await trace("of=EXPENSE");
    const page = await overview();
    expect(body.amountMinor).toBe(page.period.expenseMinor);
    expect(amounts(body.parts)).toEqual([
      ["FUEL", 330_000, 4],
      ["INSURANCE", 85_000, 2],
      ["REPAIRS", 80_000, 2],
    ]);
    expect(body.parts.map((part) => part.amountMinor)).toEqual(
      page.expensesByCategory.map((row) => row.period.expenseMinor),
    );
  });

  it("splits the profit by truck: losses first, then the money on no truck", async () => {
    const body = await trace("of=PROFIT&by=VEHICLE");
    const page = await overview();
    expect(body.amountMinor).toBe(page.companyProfit!.period.companyProfitMinor);
    expect(amounts(body.parts)).toEqual([
      ["T2", -100_000, 4],
      ["T3", 200_000, 2],
      ["T1", 290_000, 3],
      ["NONE REVENUE", 40_000, 1],
      ["NONE EXPENSE", -85_000, 2],
    ]);
    // The split receipt sits under two trucks and is still one entry.
    expect(body.entryCount).toBe(11);
  });

  it("opens every part into a level worth the part, down to the entries", async () => {
    for (const vehicle of ["", `&assetId=${trucks.t1}`, `&assetId=${trucks.t2}`, "&assetId=NONE"]) {
      for (const branch of ["", `&branchId=${doualaId}`, `&branchId=${yaoundeId}`]) {
        const top = await trace(`of=PROFIT${vehicle}${branch}`);
        for (const direction of top.parts) {
          if (direction.kind !== "DIRECTION") throw new Error("expected directions");
          const level = await trace(`of=${direction.direction}${vehicle}${branch}`);
          expect(level.amountMinor).toBe(Math.abs(direction.amountMinor));
          expect(level.entryCount).toBe(direction.entryCount);
          for (const part of level.parts) {
            if (part.kind !== "CATEGORY") throw new Error("expected categories");
            const rows = await trace(`of=${direction.direction}&category=${part.category.code}${vehicle}${branch}`);
            expect(rows.amountMinor).toBe(part.amountMinor);
            expect(rows.parts).toHaveLength(part.entryCount);
            expect(rows.category).toEqual(part.category);
          }
        }
      }
    }
  });

  it("lists the entries largest first, with the share that counts and the cancelled one at zero", async () => {
    const body = await trace(`of=EXPENSE&category=FUEL&assetId=${trucks.t2}`);
    expect(body.vehicle).toMatchObject({ assetId: trucks.t2, assetCode: "T2" });
    expect(body.parts).toEqual([
      expect.objectContaining({
        kind: "ENTRY",
        entryId: entries.split,
        amountMinor: 20_000,
        wholeAmountMinor: 30_000,
        assetCodes: ["T1", "T2"],
        description: "Gasoil Bonabéri",
        counterpartyName: "Tradex",
        cancelled: false,
      }),
      expect.objectContaining({ entryId: entries.cancelled, amountMinor: 0, wholeAmountMinor: null, cancelled: true }),
    ]);
  });

  it("counts a corrected expense once, at its right amount, with the mistake at zero beside it", async () => {
    const body = await trace(`of=EXPENSE&category=REPAIRS&assetId=${trucks.t2}`);
    expect(body.parts).toEqual([
      expect.objectContaining({ entryId: entries.corrected, amountMinor: 80_000, cancelled: false }),
      expect.objectContaining({ entryId: entries.mistaken, amountMinor: 0, cancelled: true }),
    ]);
  });

  it("shows a refused expense nowhere: not counted, and no longer waiting", async () => {
    const body = await trace(`of=EXPENSE&category=FUEL&assetId=${trucks.t1}`);
    const listed = body.parts.flatMap((part) => (part.kind === "ENTRY" ? [part.entryId] : []));
    expect(listed).toHaveLength(2);
    expect(listed).not.toContain(entries.refused);
    expect(body.notCounted.waiting.entries.map((entry) => entry.entryId)).toEqual([entries.waiting]);
  });

  it("closes a long list with the rest, so it still adds up", async () => {
    const body = await trace("of=EXPENSE&category=FUEL&limit=1");
    expect(body).toMatchObject({ amountMinor: 330_000, entryCount: 4 });
    expect(amounts(body.parts).slice(1)).toEqual([["REST", 130_000, 3]]);
  });

  it("says what everything else is made of", async () => {
    const body = await trace("of=EXPENSE&exceptCategories=FUEL,INSURANCE");
    expect(amounts(body.parts)).toEqual([["REPAIRS", 80_000, 2]]);
  });

  it("explains a branch the way the branch page groups it", async () => {
    for (const chosen of ["", `branchId=${doualaId}`, `branchId=${yaoundeId}`]) {
      const page = await overview(`?${chosen}`);
      for (const branch of page.branches!) {
        const figure = async (query: string) =>
          (await trace(`${query}&vehicleBranchId=${branch.branchId}&${chosen}`)).amountMinor;
        expect(await figure("of=PROFIT"), chosen).toBe(branch.vehicleProfitMinor);
        expect(await figure("of=PROFIT&by=VEHICLE"), chosen).toBe(branch.vehicleProfitMinor);
        expect(await figure("of=REVENUE"), chosen).toBe(branch.revenueMinor);
        expect(await figure("of=EXPENSE&by=VEHICLE"), chosen).toBe(branch.expenseMinor);
      }
      for (const vehicle of page.vehicles!) {
        const body = await trace(`of=PROFIT&assetId=${vehicle.assetId}&${chosen}`);
        expect(body.amountMinor, chosen).toBe(vehicle.profitMinor);
      }
    }
  });

  it("names what waits, its amount and who decides it, and never counts it", async () => {
    const body = await trace("of=PROFIT");
    const page = await overview();
    expect(body.notCounted.waiting).toMatchObject({ count: 1, amountMinor: 300_000 });
    expect(body.notCounted.waiting).toMatchObject({
      count: page.notCounted!.waitingApproval.count,
      amountMinor: page.notCounted!.waitingApproval.amountMinor,
      revenueMinor: 0,
      expenseMinor: 300_000,
    });
    const [entry] = body.notCounted.waiting.entries;
    expect(entry).toMatchObject({ entryId: entries.waiting, amountMinor: 300_000, assetCodes: ["T1"], others: 0 });
    // Finance recorded it, so Finance cannot decide it: Direction does.
    expect(entry!.waitsFor).toHaveLength(1);
    expect(entry!.waitsFor[0]).toMatchObject({ role: "DIRECTOR" });
    // Narrowed with the figure: nothing waits on the other truck, or in revenue.
    expect((await trace(`of=EXPENSE&assetId=${trucks.t2}`)).notCounted.waiting.count).toBe(0);
    expect((await trace("of=REVENUE")).notCounted.waiting.count).toBe(0);
    expect((await trace(`of=EXPENSE&category=FUEL&assetId=${trucks.t1}`)).notCounted.waiting).toMatchObject({
      count: 1,
      amountMinor: 300_000,
    });
  });

  it("never shows another branch's money", async () => {
    const admin = actors.ADMIN;
    const body = await trace("of=PROFIT", admin);
    expect(body.amountMinor).toBe((await overview("", admin)).period.profitMinor);
    expect(body.amountMinor).toBe(170_000);
    expect(amounts((await trace("of=PROFIT&by=VEHICLE", admin)).parts)).toEqual([
      ["T2", -100_000, 4],
      ["T1", 290_000, 3],
      ["NONE REVENUE", 40_000, 1],
      ["NONE EXPENSE", -60_000, 1],
    ]);
    expect(await status(`${window}&of=PROFIT&assetId=${trucks.t3}`, admin)).toBe(404);
    expect(await status(`${window}&of=PROFIT&assetId=${randomUUID()}`, actors.DIRECTOR)).toBe(404);
    const other = await trace(`of=EXPENSE&branchId=${yaoundeId}`, admin);
    expect(other).toMatchObject({ amountMinor: 0, entryCount: 0, parts: [] });
  });

  it("refuses roles that see no totals, and keeps the profit from the cashier", async () => {
    for (const role of ["TECHNICIAN", "DRIVER"] as const) {
      expect(await status(`${window}&of=EXPENSE`, actors[role]), role).toBe(403);
    }
    const cashier = actors.CASHIER;
    for (const query of ["of=PROFIT", "of=EXPENSE&by=VEHICLE", `of=REVENUE&assetId=${trucks.t1}`, `of=EXPENSE&vehicleBranchId=${doualaId}`]) {
      expect(await status(`${window}&${query}`, cashier), query).toBe(403);
    }
    await trace("of=EXPENSE", cashier);
    await setModule(ctx.db, workspaceId, "INVENTORY", false);
    await setModule(ctx.db, workspaceId, "FINANCE", false);
    expect(await status(`${window}&of=PROFIT`, actors.DIRECTOR)).toBe(403);
    await setModule(ctx.db, workspaceId, "FINANCE", true);
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
  });

  it("says an empty window is empty, and refuses a window or a category that makes no sense", async () => {
    const director = actors.DIRECTOR;
    const empty = await api.get(director.token, "/v1/finance/trace?of=PROFIT&from=2020-01-01&to=2020-01-31");
    expect(empty.body).toMatchObject({ amountMinor: 0, entryCount: 0, parts: [], notCounted: { waiting: { count: 0, entries: [] } } });
    expect(await status("of=PROFIT&from=2020-02-01&to=2020-01-31", director)).toBe(400);
    expect(await status("of=PROFIT", director)).toBe(400);
    expect(await status(`${window}&of=EXPENSE&category=NOPE`, director)).toBe(404);
  });

  it("opens the same rows in the entries list over the same window", async () => {
    const list = await api.get(
      actors.DIRECTOR.token,
      `/v1/finance/entries?view=events&direction=EXPENSE&economicFrom=${from}&economicTo=${today}&status=POSTED&limit=100`,
    );
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const items = (list.body as FinancialEntryListResponse).entries;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.economicDate >= from && item.economicDate <= today)).toBe(true);
    const before = await api.get(
      actors.DIRECTOR.token,
      "/v1/finance/entries?view=events&economicFrom=2020-01-01&economicTo=2020-01-31",
    );
    expect((before.body as FinancialEntryListResponse).entries).toEqual([]);
  });

  it("names who approved a waiting entry once it is approved, and counts it", async () => {
    const before = await trace("of=EXPENSE");
    const waiting = await api.get(actors.DIRECTOR.token, `/v1/finance/entries/${entries.waiting}`);
    expect(waiting.body).toMatchObject({ approval: null });
    await api.ok(
      actors.DIRECTOR.token,
      "approve-entry",
      { entryId: entries.waiting },
      { expectedVersion: (waiting.body as { rowVersion: number }).rowVersion },
    );
    const approved = await api.get(actors.DIRECTOR.token, `/v1/finance/entries/${entries.waiting}`);
    expect((approved.body as { approval: { by: unknown; at: string } | null }).approval).toMatchObject({
      by: { principalId: actors.DIRECTOR.principalId },
      at: expect.any(String),
    });
    const after = await trace("of=EXPENSE");
    expect(after.amountMinor).toBe(before.amountMinor + 300_000);
    expect(after.notCounted.waiting.count).toBe(0);
  });

  it("puts a store part on its truck without moving the profit, and names the part", async () => {
    const itemId = randomUUID();
    const before = await trace("of=PROFIT");
    const before2 = await trace(`of=PROFIT&assetId=${trucks.t2}`);
    const spent = await trace("of=EXPENSE");
    const companyCosts = await trace("of=EXPENSE&assetId=NONE");
    await api.ok(actors.DIRECTOR.token, "create-inventory-item", { id: itemId, name: "Pneu 315/80", unit: "PIECE" });
    await api.ok(actors.DIRECTOR.token, "record-opening-stock", {
      movementId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity: 4,
      unitPriceMinor: 150_000,
      economicDate: today,
    });
    await api.ok(actors.DIRECTOR.token, "issue-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      quantity: 1,
      economicDate: today,
      assetId: trucks.t2,
    });
    const after = await trace("of=PROFIT");
    expect([after.amountMinor, after.entryCount]).toEqual([before.amountMinor, before.entryCount]);
    expect(await trace("of=EXPENSE")).toEqual(spent);
    expect((await trace("of=EXPENSE&assetId=NONE")).amountMinor).toBe(companyCosts.amountMinor);

    const truck = await trace(`of=PROFIT&assetId=${trucks.t2}`);
    expect(truck.amountMinor).toBe(before2.amountMinor - 150_000);
    const page = await overview();
    const byVehicle = await trace("of=PROFIT&by=VEHICLE");
    for (const part of byVehicle.parts) {
      if (part.kind !== "VEHICLE") continue;
      expect(part.amountMinor).toBe(page.vehicles!.find((row) => row.assetId === part.vehicle.assetId)!.profitMinor);
    }

    const categories = await trace(`of=EXPENSE&assetId=${trucks.t2}`);
    const rows = await Promise.all(
      categories.parts.flatMap((part) =>
        part.kind === "CATEGORY" ? [trace(`of=EXPENSE&assetId=${trucks.t2}&category=${part.category.code}`)] : [],
      ),
    );
    const parts = rows.flatMap((level) => level.parts).filter((part) => part.kind === "ENTRY" && part.stockMovement !== null);
    expect(parts).toEqual([
      expect.objectContaining({ amountMinor: 150_000, wholeAmountMinor: null, stockMovement: { itemName: "Pneu 315/80", quantity: 1 } }),
    ]);
  });
});
