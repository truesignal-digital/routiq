import { randomUUID } from "node:crypto";
import {
  financeOverviewResponse,
  financeTraceResponse,
  financialEntryListResponse,
  periodDetailResponse,
  periodsResponse,
  supplierSpendResponse,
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
 * cancellation. Its money counts by the month an entry was posted in, so each
 * reading is checked against the rows and the sums its links open.
 */
describe("GET /v1/finance/periods/:periodCode", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  const actors = {} as Record<Role, Actor>;
  let yaoundeFinance: Actor;
  const current = currentBusinessDate(new Date(), "Africa/Douala").slice(0, 7);
  const last = shiftMonth(current, -1);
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

  /** Money › Overview, whose chart must show last month's figures as the card does. */
  async function onMoney(range: "LAST_MONTH" | "THIS_MONTH" = "LAST_MONTH") {
    const reply = await api.get(actors.DIRECTOR.token, `/v1/finance/overview?range=${range}`);
    const { period, series } = financeOverviewResponse.parse(reply.body);
    const { revenueMinor, expenseMinor, profitMinor } = period;
    if (range === "LAST_MONTH") expect(series.at(-1)).toEqual({ periodCode: last, revenueMinor, expenseMinor, profitMinor });
    return { revenueMinor, expenseMinor, profitMinor };
  }

  async function supplierTotal(code: string): Promise<number> {
    const reply = await api.get(actors.DIRECTOR.token, `/v1/finance/supplier-spend?month=${code}`);
    return supplierSpendResponse.parse(reply.body).totalMinor;
  }

  /** The month, with every count and figure equal to what its link opens, and to the months list. */
  async function checked(code = last, actor = actors.DIRECTOR): Promise<PeriodDetailResponse> {
    const opened = await month(code, actor);
    const { elsewhere } = opened;
    const days = `economicMonth=${code}`;
    expect(await rows(`periodCode=${code}&status=LEDGER`, actor)).toHaveLength(opened.readableEntryCount);
    expect(await rows(`${days}&status=SUBMITTED`, actor)).toHaveLength(opened.waitingCount - elsewhere.waitingCount);
    if (opened.status === "OPEN") {
      expect(await rows(`${days}&evidence=MISSING`, actor)).toHaveLength(
        opened.receiptsMissingCount - elsewhere.receiptsMissingCount,
      );
    }
    const figures: Array<[string, number]> = [
      ["of=PROFIT", opened.profitMinor],
      ["of=REVENUE", opened.revenueMinor],
      ["of=EXPENSE", opened.expenseMinor],
      ...opened.categories.map((line): [string, number] => [`of=EXPENSE&category=${line.code}`, line.expenseMinor]),
    ];
    for (const [figure, amountMinor] of figures) {
      const reply = await api.get(
        actor.token,
        `/v1/finance/trace?${figure}&from=${code}-01&to=${code}-28&periodCode=${code}`,
      );
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(financeTraceResponse.parse(reply.body).amountMinor, figure).toBe(amountMinor);
    }
    const list = periodsResponse.parse((await api.get(actor.token, "/v1/finance/periods")).body);
    const listed = list.periods.find((period) => period.periodCode === code);
    expect(listed).toEqual({
      periodCode: code,
      status: opened.status,
      lockedAt: opened.lockedAt,
      entryCount: opened.entryCount,
      waitingCount: opened.waitingCount,
      receiptsMissingCount: opened.receiptsMissingCount,
      rowVersion: opened.rowVersion,
    });
    for (const { datedMonth, postedMonth, entryCount } of opened.late) {
      expect(await rows(`economicMonth=${datedMonth}&periodCode=${postedMonth}`, actor)).toHaveLength(entryCount);
    }
    if (actor.token === actors.DIRECTOR.token) expect(opened.entryCount).toBe(opened.readableEntryCount);
    for (const { code: category, cancels } of opened.categories) {
      for (const { datedMonth, entryId } of cancels) {
        const opens = await rows(`economicMonth=${datedMonth}&periodCode=${code}&category=${category}`, actor);
        const cancelling = opens.filter((entry) => entry.reversesEntryId !== null).map((entry) => entry.id);
        if (entryId === null) expect(cancelling.length).toBeGreaterThan(1);
        else expect(cancelling).toEqual([entryId]);
      }
    }
    return opened;
  }

  const figures = ({ revenueMinor, expenseMinor, profitMinor }: PeriodDetailResponse) => ({
    revenueMinor,
    expenseMinor,
    profitMinor,
  });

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

  it("shows an open month, equal to Money while nothing came late, with what still blocks closing", async () => {
    const opened = await checked();
    expect(await onMoney()).toEqual(figures(opened));
    expect(opened).toMatchObject({
      periodCode: last,
      currentPeriodCode: current,
      status: "OPEN",
      lockedAt: null,
      revenueMinor: 500_000,
      expenseMinor: 240_000,
      profitMinor: 260_000,
      // The cancelled repair is one line with its cancellation; the waiting fuel is in no total.
      readableEntryCount: 5,
      waitingCount: 1,
      elsewhere: { waitingCount: 0, receiptsMissingCount: 0 },
      late: [],
      events: [],
    });
    expect(opened.categories.map(({ code, expenseMinor }) => [code, expenseMinor])).toEqual([
      ["FUEL", 150_000],
      ["REPAIRS", 90_000],
    ]);
    expect(opened.receiptsMissingCount).toBeGreaterThan(0);
  });

  it("never moves a closed month: the current one takes a late entry and a late cancellation", async () => {
    const before = await checked();
    await api.ok(actors.FINANCE.token, "lock-period", { periodCode: last }, { expectedVersion: before.rowVersion });
    await record(actors.DIRECTOR, "EXPENSE", "TOLLS", 11_000);
    await cancel(rent);

    const closed = await checked();
    expect(closed.lockedAt).not.toBeNull();
    const { revenueMinor, expenseMinor, profitMinor, categories, readableEntryCount, entryCount } = before;
    expect(closed).toMatchObject({
      status: "LOCKED",
      revenueMinor,
      expenseMinor,
      profitMinor,
      categories,
      readableEntryCount,
      entryCount,
      late: [{ datedMonth: last, postedMonth: current, entryCount: 2 }],
    });
    // Every other month's figure is the closed month's too: Money, its chart and By supplier.
    expect(await onMoney()).toEqual({ revenueMinor, expenseMinor, profitMinor });
    expect(await supplierTotal(last)).toBe(expenseMinor);
    expect(await onMoney("THIS_MONTH")).toEqual({
      revenueMinor: 0,
      expenseMinor: 11_000 - 90_000,
      profitMinor: 90_000 - 11_000,
    });
    expect(await supplierTotal(current)).toBe(11_000 - 90_000);

    const running = await checked(current);
    expect(running).toMatchObject({
      late: closed.late,
      revenueMinor: 0,
      expenseMinor: 11_000 - 90_000,
      readableEntryCount: 2,
      entryCount: 2,
    });
    expect(running.categories.map(({ code, expenseMinor: spent }) => [code, spent])).toEqual([
      ["TOLLS", 11_000],
      ["REPAIRS", -90_000],
    ]);
    // Below zero because of the repair of the closed month, and only that line says so.
    expect(running.categories.map(({ cancels }) => cancels)).toEqual([
      [],
      [{ datedMonth: last, entryId: expect.any(String) as string }],
    ]);
  });

  it("counts an entry cancelled in its own month once, everywhere", async () => {
    const before = await checked(current);
    await cancel(await record(actors.DIRECTOR, "EXPENSE", "PARKING", 4_000, { economicDate: `${current}-01` }));
    const after = await checked(current);
    expect(after.readableEntryCount).toBe(before.readableEntryCount + 1);
    expect(after.categories).toEqual(before.categories);
  });

  it("gives the reason for a category below zero only while the cancellations are the reason", async () => {
    const repairs = async () => (await checked(current)).categories.find(({ code }) => code === "REPAIRS");
    await cancel(await record(actors.DIRECTOR, "EXPENSE", "REPAIRS", 5_000));
    // Recorded late and cancelled here: both sides are this month's, so it takes nothing back.
    expect(await repairs()).toMatchObject({ expenseMinor: -90_000, cancels: [{ entryId: expect.any(String) as string }] });

    await record(actors.DIRECTOR, "EXPENSE", "REPAIRS", 100_000);
    expect(await repairs()).toMatchObject({ expenseMinor: 10_000, cancels: [] });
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

  it("counts what blocks closing over the whole company, and shows a Finance member only their branches' money", async () => {
    const whole = await checked();
    expect(whole.waitingCount).toBe(1);
    expect(whole.receiptsMissingCount).toBeGreaterThan(0);
    const blockers = { waitingCount: whole.waitingCount, receiptsMissingCount: whole.receiptsMissingCount };

    const none = await checked(last, yaoundeFinance);
    expect(none).toMatchObject({
      ...blockers,
      elsewhere: blockers,
      revenueMinor: 0,
      expenseMinor: 0,
      profitMinor: 0,
      categories: [],
      readableEntryCount: 0,
      otherCurrencyEntries: 0,
      late: [],
    });

    await record(actors.DIRECTOR, "EXPENSE", "FUEL", 7_000, { branchCode: "YDE" });
    const own = await checked(last, yaoundeFinance);
    expect(own).toMatchObject({
      waitingCount: blockers.waitingCount,
      receiptsMissingCount: blockers.receiptsMissingCount + 1,
      elsewhere: blockers,
      expenseMinor: 7_000,
      readableEntryCount: 1,
      late: [],
    });
    expect(own.categories.map(({ code, expenseMinor }) => [code, expenseMinor])).toEqual([["FUEL", 7_000]]);
    expect((await checked()).elsewhere).toEqual({ waitingCount: 0, receiptsMissingCount: 0 });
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
    expect(await month(current, stranger)).toMatchObject({ status: "OPEN", rowVersion: 0, entryCount: 0, readableEntryCount: 0 });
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
