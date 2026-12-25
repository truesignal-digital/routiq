import { randomUUID } from "node:crypto";
import {
  financeOverviewResponse,
  financialEntryListResponse,
  periodDetailResponse,
  type FinancialEntryListItem,
  type PeriodDetailResponse,
  type Role,
} from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { shiftMonth } from "./asset-finance.js";
import { currentBusinessDate } from "./business-date.js";

/**
 * One month opened (#890): last month with revenue, two kinds of expense, a
 * cancelled one, one waiting, then closed, then one late entry and one late
 * cancellation. Its figures are checked against Money's own reads, and each
 * count against the rows its link lists.
 */
describe("GET /v1/finance/periods/:periodCode", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  const actors = {} as Record<Role, Actor>;
  let yaoundeFinance: Actor;
  const current = currentBusinessDate(new Date(), "Africa/Douala").slice(0, 7);
  const last = shiftMonth(current, -1);
  const days = `economicMonth=${last}`;
  const names = { closer: "Nadège Finance", opener: "Émilienne Direction" };

  async function record(
    actor: Actor,
    direction: "REVENUE" | "EXPENSE",
    categoryCode: string,
    amountMinor: number,
    extra: Record<string, unknown> = {},
  ) {
    const entryId = randomUUID();
    const reply = await api.ok(actor.token, direction === "REVENUE" ? "record-revenue" : "record-expense", {
      entryId,
      branchCode: "DLA",
      categoryCode,
      economicDate: `${last}-10`,
      amountMinor,
      paymentMethod: "CASH",
      postings: [{ amountMinor }],
      ...extra,
    });
    return { entryId, rowVersion: reply.rowVersion };
  }

  const cancel = (entry: { entryId: string; rowVersion: number }) =>
    api.ok(
      actors.FINANCE.token,
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: entry.entryId, reasonCode: "WRONG_DETAILS" },
      { expectedVersion: entry.rowVersion },
      2,
    );

  async function month(code = last, actor = actors.DIRECTOR): Promise<PeriodDetailResponse> {
    const reply = await api.get(actor.token, `/v1/finance/periods/${code}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    const body = periodDetailResponse.parse(reply.body);
    expect(body.profitMinor).toBe(body.revenueMinor - body.expenseMinor);
    expect(body.categories.reduce((sum, category) => sum + category.expenseMinor, 0)).toBe(body.expenseMinor);
    return body;
  }

  async function rows(query: string, actor = actors.DIRECTOR): Promise<FinancialEntryListItem[]> {
    const reply = await api.get(actor.token, `/v1/finance/entries?limit=100&${query}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return financialEntryListResponse.parse(reply.body).entries;
  }

  /** Money › Overview on the same month, and the entries the page links to. */
  async function matchesMoney(actor = actors.DIRECTOR): Promise<PeriodDetailResponse> {
    const opened = await month(last, actor);
    const reply = await api.get(actor.token, "/v1/finance/overview?range=LAST_MONTH");
    const { period, currency } = financeOverviewResponse.parse(reply.body);
    expect(opened).toMatchObject({
      from: period.from,
      to: period.to,
      currency,
      revenueMinor: period.revenueMinor,
      expenseMinor: period.expenseMinor,
      profitMinor: period.profitMinor,
    });
    expect(await rows(`${days}&status=LEDGER`, actor)).toHaveLength(opened.datedEntryCount);
    expect(await rows(`${days}&status=SUBMITTED`, actor)).toHaveLength(opened.waitingCount);
    expect(await rows(`${days}&evidence=MISSING`, actor)).toHaveLength(opened.receiptsMissingCount);
    for (const { datedMonth, postedMonth, entryCount } of opened.late) {
      expect(await rows(`economicMonth=${datedMonth}&periodCode=${postedMonth}`, actor)).toHaveLength(entryCount);
    }
    return opened;
  }

  let rent: { entryId: string; rowVersion: number };

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    actors.DIRECTOR = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR", displayName: names.opener });
    actors.FINANCE = await seedActor(ctx.db, { workspaceId, role: "FINANCE", displayName: names.closer });
    yaoundeFinance = await seedActor(ctx.db, { workspaceId, role: "FINANCE", branchIds: [yaounde!.id] });
    for (const role of ["ADMIN", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      actors[role] = await seedActor(ctx.db, { workspaceId, role, branchIds: [seeded.branch.id] });
    }

    const director = actors.DIRECTOR;
    await record(director, "REVENUE", "FREIGHT_REVENUE", 500_000);
    await record(director, "EXPENSE", "FUEL", 120_000);
    await record(director, "EXPENSE", "FUEL", 30_000);
    rent = await record(director, "EXPENSE", "REPAIRS", 90_000);
    await cancel(await record(director, "EXPENSE", "REPAIRS", 45_000));
    // Above what a driver may spend without approval.
    await record(actors.DRIVER, "EXPENSE", "FUEL", 150_000);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("shows an open month as Money does, with what still blocks closing", async () => {
    const opened = await matchesMoney();
    expect(opened).toMatchObject({
      periodCode: last,
      currentPeriodCode: current,
      status: "OPEN",
      lockedAt: null,
      revenueMinor: 500_000,
      expenseMinor: 240_000,
      profitMinor: 260_000,
      // The cancelled repair is one line with its cancellation; the waiting fuel is in no total.
      datedEntryCount: 5,
      waitingCount: 1,
      late: [],
      events: [],
    });
    expect(opened.categories.map(({ code, expenseMinor }) => [code, expenseMinor])).toEqual([
      ["FUEL", 150_000],
      ["REPAIRS", 90_000],
    ]);
    expect(opened.receiptsMissingCount).toBeGreaterThan(0);
    // The months list says the same for a reader of every branch.
    const list = (await api.get(actors.DIRECTOR.token, "/v1/finance/periods")).body as {
      periods: Array<Record<string, unknown>>;
    };
    expect(list.periods.find((period) => period.periodCode === last)).toMatchObject({
      entryCount: opened.entryCount,
      waitingCount: opened.waitingCount,
      receiptsMissingCount: opened.receiptsMissingCount,
      rowVersion: opened.rowVersion,
    });
  });

  it("keeps equal to Money after closing, with a late entry and a late cancellation", async () => {
    const before = await month();
    await api.ok(actors.FINANCE.token, "lock-period", { periodCode: last }, { expectedVersion: before.rowVersion });
    await record(actors.DIRECTOR, "EXPENSE", "TOLLS", 11_000);
    await cancel(rent);

    const closed = await matchesMoney();
    expect(closed).toMatchObject({
      status: "LOCKED",
      revenueMinor: 500_000,
      expenseMinor: 161_000,
      late: [{ datedMonth: last, postedMonth: current, entryCount: 2 }],
      // The closed book itself took neither.
      entryCount: before.entryCount,
      datedEntryCount: 6,
    });
    expect(closed.lockedAt).not.toBeNull();
    expect(closed.categories.map(({ code, expenseMinor }) => [code, expenseMinor])).toEqual([
      ["FUEL", 150_000],
      ["TOLLS", 11_000],
    ]);

    // The month that took them in says so too; its own money does not count them.
    const running = await month(current);
    expect(running).toMatchObject({ late: closed.late, expenseMinor: 0, datedEntryCount: 0, entryCount: 2 });
  });

  it("says who closed and who reopened it, newest first, with the reason", async () => {
    const reopened = await api.ok(
      actors.DIRECTOR.token,
      "reopen-period",
      { periodCode: last, reason: "Reçu de péage retrouvé" },
      { expectedVersion: (await month()).rowVersion },
    );
    const { status, rowVersion, events } = await month();
    expect({ status, rowVersion }).toEqual({ status: "OPEN", rowVersion: reopened.rowVersion });
    expect(events.map(({ kind, actor, reason }) => [kind, actor.displayName, reason])).toEqual([
      ["REOPENED", names.opener, "Reçu de péage retrouvé"],
      ["CLOSED", names.closer, null],
    ]);
  });

  it("reads inside a Finance member's own branches", async () => {
    const elsewhere = await matchesMoney(yaoundeFinance);
    expect(elsewhere).toMatchObject({ revenueMinor: 0, expenseMinor: 0, datedEntryCount: 0, waitingCount: 0, categories: [] });
  });

  it("refuses everyone who may not close a month", async () => {
    for (const role of ["ADMIN", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      const reply = await api.get(actors[role].token, `/v1/finance/periods/${last}`);
      expect(reply, role).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
    }
  });

  it("answers for a month that exists, and only for a month", async () => {
    const get = async (code: string) => (await api.get(actors.FINANCE.token, `/v1/finance/periods/${code}`)).status;
    expect(await get("2019-01")).toBe(404);
    expect(await get("2026-13")).toBe(400);
    expect(await get("latest")).toBe(400);
  });

  it("opens the running month before its first entry, and nothing of another company", async () => {
    const other = await seedWorkspace(ctx.db);
    const stranger = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DIRECTOR" });
    expect(await month(current, stranger)).toMatchObject({ status: "OPEN", rowVersion: 0, entryCount: 0, datedEntryCount: 0 });
    expect((await api.get(stranger.token, `/v1/finance/periods/${last}`)).status).toBe(404);
  });

  it("is off with Money", async () => {
    await setModule(ctx.db, workspaceId, "FINANCE", false);
    try {
      const reply = await api.get(actors.DIRECTOR.token, `/v1/finance/periods/${last}`);
      expect(reply).toMatchObject({ status: 403, body: { error: { code: "MODULE_DISABLED" } } });
    } finally {
      await setModule(ctx.db, workspaceId, "FINANCE", true);
    }
  });
});
