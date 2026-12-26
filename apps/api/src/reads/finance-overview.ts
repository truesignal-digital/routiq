import {
  canReadLedger,
  EXPENSES_UP_PERCENT,
  FLAT_PERCENT,
  financeOverviewQuery,
  financeOverviewResponse,
  ledgerEntryStatuses,
  MONEY_OVERVIEW_READER_ROLES,
  OVERVIEW_SERIES_MONTHS,
  type FinanceOverviewResponse,
  type MoneySummary,
  type OverviewChange,
  type OverviewCompanyProfit,
  type OverviewNoticeChange,
  type OverviewRange,
  type OverviewStockMoves,
  type SummaryTemplate,
} from "@routiq/contracts";
import { and, eq, gte, inArray, lt, lte, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import {
  activities,
  assets,
  branches,
  categories,
  financialEntries,
  financialPostings,
  postingPeriods,
  workspaces,
} from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { shiftMonth } from "./asset-finance.js";
import { addDays, currentBusinessDate } from "./business-date.js";
import { defineRead } from "./define-read.js";
import { entryEvidenceMissingSql } from "./entry-evidence.js";
import { monthBounds } from "./finance.js";
import { readableEntrySql } from "./money-scope.js";
import { loadOverviewNotice } from "./overview-notice.js";
import { invalidRequest } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";
import { tripKm } from "./trip-km.js";
import { readableTripSql, tripEndedAtSql } from "./trip-scope.js";
import { dayStartSql, workspaceTimezone } from "./workspace-day.js";
import { ordinaryEntrySql } from "./entry-kind.js";

/** A calendar window, both dates inclusive. */
export interface DateWindow {
  from: string;
  to: string;
}

const lastDayOf = (month: string): string => addDays(monthBounds(month).to, -1);

/**
 * The period a range covers on `today` (a workspace business date) and the one
 * it is compared with: this month so far against the same days of last month,
 * clamped to that month's length; otherwise whole closed months against the
 * same number of months just before.
 */
export function overviewWindows(
  today: string,
  range: OverviewRange,
): { period: DateWindow; comparison: DateWindow } {
  const month = today.slice(0, 7);
  if (range === "THIS_MONTH") {
    const previous = shiftMonth(month, -1);
    const lastDay = lastDayOf(previous);
    const day = Math.min(Number(today.slice(8, 10)), Number(lastDay.slice(8, 10)));
    return {
      period: { from: `${month}-01`, to: today },
      comparison: { from: `${previous}-01`, to: `${previous}-${String(day).padStart(2, "0")}` },
    };
  }
  const months = range === "LAST_MONTH" ? 1 : range === "THREE_MONTHS" ? 3 : 12;
  return {
    period: { from: `${shiftMonth(month, -months)}-01`, to: lastDayOf(shiftMonth(month, -1)) },
    comparison: {
      from: `${shiftMonth(month, -2 * months)}-01`,
      to: lastDayOf(shiftMonth(month, -months - 1)),
    },
  };
}

/**
 * The windows the "expenses are up" notice compares, whatever the range: the
 * month so far against the same days of last month; before the 3rd, last month
 * against the month before.
 */
export function noticeWindows(today: string): { period: DateWindow; comparison: DateWindow } {
  const month = today.slice(0, 7);
  if (Number(today.slice(8, 10)) < 3) {
    const last = shiftMonth(month, -1);
    const before = shiftMonth(month, -2);
    return {
      period: { from: `${last}-01`, to: lastDayOf(last) },
      comparison: { from: `${before}-01`, to: lastDayOf(before) },
    };
  }
  return overviewWindows(today, "THIS_MONTH");
}

/** The closed months the chart draws, oldest first. */
export function overviewSeriesMonths(today: string): string[] {
  const month = today.slice(0, 7);
  return Array.from({ length: OVERVIEW_SERIES_MONTHS }, (_, i) =>
    shiftMonth(month, i - OVERVIEW_SERIES_MONTHS),
  );
}

/**
 * The entries a period result counts in `window` (ARCHITECTURE.md §3.4): by
 * their own date, except one that came after its month was closed. That one
 * counts from the first day of the month it was posted in, so a closed month's
 * figures never move.
 */
export const within = (window: DateWindow): SQL =>
  or(
    and(
      eq(financialEntries.isLatePosting, false),
      gte(financialEntries.economicDate, window.from),
      lte(financialEntries.economicDate, window.to),
    ),
    and(
      eq(financialEntries.isLatePosting, true),
      sql`${financialEntries.postingPeriodId} in (
        select p.id from ${postingPeriods} p
        where p.period_code || '-01' between ${window.from} and ${window.to}
      )`,
    ),
  )!;

/** The month a period result counts an entry in: `within`'s rule, as a value. */
const countedMonth = sql<string>`case when ${financialEntries.isLatePosting}
  then (select p.period_code from ${postingPeriods} p where p.id = ${financialEntries.postingPeriodId})
  else to_char(${financialEntries.economicDate}, 'YYYY-MM') end`;

export const entryJoin = and(
  eq(financialEntries.workspaceId, financialPostings.workspaceId),
  eq(financialEntries.id, financialPostings.financialEntryId),
);

/**
 * The lines every money figure counts: the entries list's own scope (branch,
 * then money scope), then the requested branch inside it, never instead of
 * it; `posted` adds the ledger statuses and the workspace currency.
 */
export function postedLineConditions(
  auth: AuthContext,
  branchId: string | undefined,
  currency: string,
): { readable: SQL[]; posted: SQL[] } {
  const readable: SQL[] = [
    readableEntrySql(auth),
    ...(branchId === undefined ? [] : [eq(financialEntries.branchId, branchId)]),
  ];
  return {
    readable,
    posted: [...readable, inArray(financialEntries.status, [...ledgerEntryStatuses]), eq(financialEntries.currency, currency)],
  };
}

/** A vehicle's posted expenses in one window, and the part in the FUEL category. */
export interface VehicleExpense {
  expense: bigint;
  fuel: bigint;
  /**
   * Litres the fuel expenses bought (#766). Null when there are none, when one
   * of them has no litres, or when one is shared with another vehicle: a sum
   * of some of the fills would read as a vehicle that burns less.
   */
  litres: number | null;
}

/**
 * Each vehicle's posted expenses in `window`, from the same lines as the
 * Overview's vehicle rows (`postedLineConditions`), so a cost per km divides
 * exactly the expenses the money Overview shows for the vehicle.
 */
export async function vehicleExpenses(
  tx: TenantTx,
  auth: AuthContext,
  branchId: string | undefined,
  currency: string,
  window: DateWindow,
): Promise<Map<string, VehicleExpense>> {
  const { posted } = postedLineConditions(auth, branchId, currency);
  const isFuel = sql<boolean>`${categories.code} = 'FUEL'`;
  // A cancelled entry and its cancellation net to nothing in the money, so
  // neither counts here.
  const standing = sql`${financialEntries.status} = 'POSTED' and ${financialEntries.reversesEntryId} is null`;
  const rows = await tx
    .select({
      assetId: financialPostings.assetId,
      fuel: isFuel,
      amountMinor: sql<string>`sum(${financialPostings.amountMinor})::text`,
      // Once per entry, whatever its number of lines.
      litres: sql<number | null>`(sum(${financialEntries.litres}) filter (where ${standing} and ${financialPostings.lineNo} = 1))::float8`,
      litresKnown: sql<boolean | null>`bool_and(
        ${financialEntries.litres} is not null
        and not exists (
          select 1 from ${financialPostings} other
          where other.workspace_id = ${financialEntries.workspaceId}
            and other.financial_entry_id = ${financialEntries.id}
            and other.asset_id is distinct from ${financialPostings.assetId}
        )
      ) filter (where ${standing})`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .innerJoin(
      categories,
      and(eq(categories.workspaceId, financialPostings.workspaceId), eq(categories.id, financialPostings.categoryId)),
    )
    .where(
      and(...posted, eq(financialEntries.direction, "EXPENSE"), within(window), sql`${financialPostings.assetId} is not null`),
    )
    .groupBy(sql`1`, sql`2`);
  const byVehicle = new Map<string, VehicleExpense>();
  for (const row of rows) {
    if (row.assetId === null) continue;
    const sums = byVehicle.get(row.assetId) ?? { expense: 0n, fuel: 0n, litres: null };
    const amount = BigInt(row.amountMinor);
    sums.expense += amount;
    if (row.fuel) {
      sums.fuel += amount;
      sums.litres = row.litresKnown === true ? row.litres : null;
    }
    byVehicle.set(row.assetId, sums);
  }
  return byVehicle;
}

/**
 * Vehicles with a fuel expense of the window still waiting for approval. Their
 * km already count, so the litres of the approved fills alone would read as a
 * vehicle that burns less (#766).
 */
export async function vehiclesWithFuelWaiting(
  tx: TenantTx,
  auth: AuthContext,
  branchId: string | undefined,
  currency: string,
  window: DateWindow,
): Promise<Set<string | null>> {
  const { readable } = postedLineConditions(auth, branchId, currency);
  const rows = await tx
    .selectDistinct({ assetId: financialPostings.assetId })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .innerJoin(
      categories,
      and(eq(categories.workspaceId, financialPostings.workspaceId), eq(categories.id, financialPostings.categoryId)),
    )
    .where(
      and(
        ...readable,
        eq(financialEntries.status, "SUBMITTED"),
        eq(financialEntries.direction, "EXPENSE"),
        within(window),
        eq(categories.code, "FUEL"),
      ),
    );
  return new Set(rows.map((row) => row.assetId));
}

/** Lifecycle states after which a vehicle takes no new records (§4.1); listed only if it has money. */
const DISPOSED = ["SOLD", "RETIRED", "WRITTEN_OFF"] as const;

/** Money totals that fold into the response, kept as bigint until the end. */
interface Money {
  revenue: bigint;
  expense: bigint;
}

const zero = (): Money => ({ revenue: 0n, expense: 0n });
const add = (money: Money, direction: "REVENUE" | "EXPENSE", amount: bigint) => {
  if (direction === "REVENUE") money.revenue += amount;
  else money.expense += amount;
};

async function loadOverview(
  tx: TenantTx,
  auth: AuthContext,
  modules: ReadonlySet<string>,
  range: OverviewRange,
  branchId: string | undefined,
): Promise<FinanceOverviewResponse> {
  const [workspace] = await tx
    .select({ currency: workspaces.defaultCurrency })
    .from(workspaces)
    .where(eq(workspaces.id, auth.workspaceId));
  const currency = workspace?.currency ?? "XAF";
  const timezone = await workspaceTimezone(tx, auth.workspaceId);
  const today = currentBusinessDate(new Date(), timezone);
  const { period, comparison } = overviewWindows(today, range);
  const seriesMonths = overviewSeriesMonths(today);

  const withProfit = canReadLedger(auth.role);
  const tripsOn = modules.has("ACTIVITIES");
  const vehiclesOn = withProfit && modules.has("ASSETS");

  const { readable, posted } = postedLineConditions(auth, branchId, currency);

  // Postings, not entry amounts: they carry the vehicle and sum to their entry
  // (§3.4), so the vehicle split and the totals are the same lines.
  const inPeriod = within(period);
  const lineRows = await tx
    .select({
      inPeriod: sql<boolean>`${inPeriod}`,
      ordinary: sql<boolean>`${ordinaryEntrySql()}`,
      direction: financialEntries.direction,
      assetId: financialPostings.assetId,
      categoryId: financialPostings.categoryId,
      amountMinor: sql<string>`sum(${financialPostings.amountMinor})::text`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .where(and(...posted, or(inPeriod, within(comparison))))
    // By position: the same expression written twice binds its dates twice,
    // and Postgres would not see the two as one group key.
    .groupBy(sql`1`, sql`2`, sql`3`, sql`4`, sql`5`);

  const seriesRows = await tx
    .select({
      periodCode: countedMonth,
      direction: financialEntries.direction,
      amountMinor: sql<string>`sum(${financialPostings.amountMinor})::text`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .where(
      and(
        ...posted,
        within({
          from: `${seriesMonths[0]}-01`,
          to: lastDayOf(seriesMonths[seriesMonths.length - 1]!),
        }),
      ),
    )
    .groupBy(sql`1`, sql`2`);

  const totals = { period: zero(), comparison: zero() };
  const companyCosts = { period: 0n, comparison: 0n };
  const revenueWithoutVehicle = { period: 0n, comparison: 0n };
  const byVehicle = new Map<string, Money>();
  const byCategory = new Map<
    string,
    { period: { expense: bigint; company: bigint }; comparison: { expense: bigint; company: bigint } }
  >();
  // Money that moved, by line: revenue under null, each expense category under its id.
  const moved = new Map<string | null, Record<"period" | "comparison", bigint>>();
  // Allocations: they sum to zero inside one entry, so only their split is news.
  const allocatedToVehicles = { period: 0n, comparison: 0n };
  const allocatedByCategory = new Map<string, Record<"period" | "comparison", bigint>>();
  const tally = <K>(into: Map<K, Record<"period" | "comparison", bigint>>, key: K, window: "period" | "comparison", amount: bigint) => {
    const sums = into.get(key) ?? { period: 0n, comparison: 0n };
    sums[window] += amount;
    into.set(key, sums);
  };
  for (const row of lineRows) {
    const amount = BigInt(row.amountMinor);
    const window = row.inPeriod ? "period" : "comparison";
    add(totals[window], row.direction, amount);
    if (row.ordinary) {
      tally(moved, row.direction === "REVENUE" ? null : row.categoryId, window, amount);
    } else {
      if (row.assetId !== null) allocatedToVehicles[window] += amount;
      tally(allocatedByCategory, row.categoryId, window, amount);
    }
    if (row.assetId === null) {
      if (row.direction === "EXPENSE") companyCosts[window] += amount;
      else revenueWithoutVehicle[window] += amount;
    } else if (window === "period") {
      const vehicle = byVehicle.get(row.assetId) ?? zero();
      add(vehicle, row.direction, amount);
      byVehicle.set(row.assetId, vehicle);
    }
    if (row.direction === "EXPENSE") {
      const category = byCategory.get(row.categoryId) ?? {
        period: { expense: 0n, company: 0n },
        comparison: { expense: 0n, company: 0n },
      };
      category[window].expense += amount;
      if (row.assetId === null) category[window].company += amount;
      byCategory.set(row.categoryId, category);
    }
  }

  // The comparison's vehicle profit is the same sum over its own lines.
  const comparisonVehicleProfit =
    totals.comparison.revenue -
    revenueWithoutVehicle.comparison -
    (totals.comparison.expense - companyCosts.comparison);

  const categoryIds = [...byCategory.keys()];
  const categoryRows =
    categoryIds.length === 0
      ? []
      : await tx
          .select({
            id: categories.id,
            code: categories.code,
            labelFr: categories.labelFr,
            labelEn: categories.labelEn,
            layer: categories.profitabilityLayer,
          })
          .from(categories)
          .where(and(eq(categories.workspaceId, auth.workspaceId), inArray(categories.id, categoryIds)));
  const expensesByCategory = categoryRows
    .map((category) => {
      const sums = byCategory.get(category.id)!;
      return {
        code: category.code,
        labelFr: category.labelFr,
        labelEn: category.labelEn,
        layer: category.layer,
        period: { expenseMinor: serializeMinor(sums.period.expense), companyCostMinor: serializeMinor(sums.period.company) },
        comparison: {
          expenseMinor: serializeMinor(sums.comparison.expense),
          companyCostMinor: serializeMinor(sums.comparison.company),
        },
      };
    })
    // A category whose lines were all cancelled nets to zero in both windows.
    .filter((row) => row.period.expenseMinor !== 0 || row.comparison.expenseMinor !== 0)
    .sort((a, b) => b.period.expenseMinor - a.period.expenseMinor || a.code.localeCompare(b.code));

  const categoryById = new Map(categoryRows.map((category) => [category.id, category]));
  const changes = [...moved]
    .map(([categoryId, sums]): OverviewChange => {
      const category = categoryId === null ? undefined : categoryById.get(categoryId);
      return {
        kind: categoryId === null ? "REVENUE" : "CATEGORY",
        category:
          category === undefined
            ? null
            : { code: category.code, labelFr: category.labelFr, labelEn: category.labelEn },
        periodMinor: serializeMinor(sums.period),
        comparisonMinor: serializeMinor(sums.comparison),
        changeMinor: serializeMinor(sums.period - sums.comparison),
      };
    })
    .filter((line) => line.periodMinor !== 0 || line.comparisonMinor !== 0)
    .sort(
      (a, b) =>
        Math.abs(b.changeMinor) - Math.abs(a.changeMinor) ||
        (a.category?.code ?? "").localeCompare(b.category?.code ?? ""),
    );

  const allocated = (code: string, sign: 1n | -1n) => {
    const id = categoryRows.find((category) => category.code === code)?.id;
    const sums = (id === undefined ? undefined : allocatedByCategory.get(id)) ?? { period: 0n, comparison: 0n };
    return { periodMinor: serializeMinor(sign * sums.period), comparisonMinor: serializeMinor(sign * sums.comparison) };
  };
  const stockMoves: OverviewStockMoves | null =
    withProfit && modules.has("INVENTORY")
      ? {
          partsOnVehicles: {
            periodMinor: serializeMinor(allocatedToVehicles.period),
            comparisonMinor: serializeMinor(allocatedToVehicles.comparison),
          },
          countDifferences: allocated("STOCK_ADJUSTMENT", 1n),
          receivedNotInvoiced: allocated("STOCK_RECEIVED_NOT_INVOICED", -1n),
        }
      : null;

  const seriesByMonth = new Map<string, Money>();
  for (const row of seriesRows) {
    const month = seriesByMonth.get(row.periodCode) ?? zero();
    add(month, row.direction, BigInt(row.amountMinor));
    seriesByMonth.set(row.periodCode, month);
  }

  const trips = tripsOn ? await loadTrips(tx, auth, branchId, period, timezone) : null;
  const vehicles = vehiclesOn ? await loadVehicles(tx, auth, branchId, byVehicle, trips) : null;
  const branchRows = vehicles === null ? null : await loadBranches(tx, auth, branchId, vehicles);

  const vehicleProfit = [...byVehicle.values()].reduce((sum, money) => sum + money.revenue - money.expense, 0n);
  const companyProfit = (
    vehicleSum: bigint,
    window: "period" | "comparison",
  ): OverviewCompanyProfit => ({
    vehicleProfitMinor: serializeMinor(vehicleSum),
    revenueWithoutVehicleMinor: serializeMinor(revenueWithoutVehicle[window]),
    companyCostsMinor: serializeMinor(companyCosts[window]),
    ordinaryCompanyCostsMinor: serializeMinor(companyCosts[window] + allocatedToVehicles[window]),
    partsFromStoreMinor: serializeMinor(allocatedToVehicles[window]),
    companyProfitMinor: serializeMinor(vehicleSum + revenueWithoutVehicle[window] - companyCosts[window]),
  });

  const gaps = await loadGaps(tx, readable, currency, period, comparison);

  const earned =
    totals.period.revenue !== 0n ||
    totals.comparison.revenue !== 0n ||
    [...seriesByMonth.values()].some((month) => month.revenue !== 0n);
  const summary = await loadSummary(tx, auth, {
    posted,
    entryJoin: entryJoin!,
    windows: { period, comparison },
    today,
    withProfit,
    earned,
    trips: trips === null ? null : { closed: trips.closedTrips, open: trips.openTrips },
  });
  const expensesUp = await loadExpensesUp(tx, posted, noticeWindows(today));
  const notice = await loadOverviewNotice(tx, auth, modules, { branchId, today, timezone }, expensesUp);

  const windowTotals = (window: DateWindow, money: Money) => ({
    from: window.from,
    to: window.to,
    revenueMinor: serializeMinor(money.revenue),
    expenseMinor: serializeMinor(money.expense),
    profitMinor: withProfit ? serializeMinor(money.revenue - money.expense) : null,
  });

  return {
    asOf: new Date().toISOString(),
    currency,
    range,
    branchId: branchId ?? null,
    view: withProfit ? "PROFIT" : "REVENUE_AND_EXPENSES",
    period: windowTotals(period, totals.period),
    comparison: windowTotals(comparison, totals.comparison),
    series: seriesMonths.map((periodCode) => {
      const month = seriesByMonth.get(periodCode) ?? zero();
      return {
        periodCode,
        revenueMinor: serializeMinor(month.revenue),
        expenseMinor: serializeMinor(month.expense),
        profitMinor: withProfit ? serializeMinor(month.revenue - month.expense) : null,
      };
    }),
    changes,
    stockMoves,
    expensesByCategory,
    vehicles,
    topExpenses: topExpenses(changes),
    topVehicles: vehicles === null ? null : topVehicles(vehicles),
    branches: branchRows,
    companyProfit: withProfit
      ? {
          period: companyProfit(vehicleProfit, "period"),
          comparison: companyProfit(comparisonVehicleProfit, "comparison"),
        }
      : null,
    counted: {
      postedEntries: gaps.postedEntries,
      comparisonPostedEntries: gaps.comparisonPostedEntries,
      closedTrips: trips === null ? null : trips.closedTrips,
    },
    notCounted: {
      waitingApproval: gaps.waitingApproval,
      missingReceipt: gaps.missingReceipt,
      openTrips: trips === null ? null : trips.openTrips,
      otherCurrencyEntries: gaps.otherCurrencyEntries,
    },
    summary,
    notice,
  };
}

/**
 * The summary sentence's template and values (#667): profit for a company
 * that records revenue and a viewer who reads profit, expenses otherwise,
 * over the range the page shows. It reads money that moved only: an allocation moves a
 * cost from the store to a vehicle and nets to zero, so it is never a reason
 * the result changed and never makes an empty month look counted.
 */
async function loadSummary(
  tx: TenantTx,
  auth: AuthContext,
  input: {
    posted: SQL[];
    entryJoin: SQL;
    windows: { period: DateWindow; comparison: DateWindow };
    today: string;
    withProfit: boolean;
    earned: boolean;
    trips: { closed: number; open: number } | null;
  },
): Promise<MoneySummary> {
  const { posted, entryJoin, windows, withProfit, trips } = input;
  const inPeriod = within(windows.period);
  const rows = await tx
    .select({
      inPeriod: sql<boolean>`${inPeriod}`,
      direction: financialEntries.direction,
      categoryId: financialPostings.categoryId,
      amountMinor: sql<string>`sum(${financialPostings.amountMinor})::text`,
    })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin)
    .where(and(...posted, ordinaryEntrySql(), or(inPeriod, within(windows.comparison))))
    .groupBy(sql`1`, sql`2`, sql`3`);

  const totals = { period: zero(), comparison: zero() };
  const byCategory = new Map<string, { period: bigint; comparison: bigint }>();
  let periodLines = 0;
  for (const row of rows) {
    const amount = BigInt(row.amountMinor);
    const window = row.inPeriod ? "period" : "comparison";
    if (row.inPeriod) periodLines += 1;
    add(totals[window], row.direction, amount);
    if (row.direction === "EXPENSE") {
      const category = byCategory.get(row.categoryId) ?? { period: 0n, comparison: 0n };
      category[window] += amount;
      byCategory.set(row.categoryId, category);
    }
  }

  const earned = input.earned || totals.period.revenue !== 0n || totals.comparison.revenue !== 0n;
  const measure: MoneySummary["measure"] = withProfit && earned ? "PROFIT" : "EXPENSES";
  const value = (money: Money) => (measure === "PROFIT" ? money.revenue - money.expense : money.expense);
  const current = value(totals.period);
  const previous = value(totals.comparison);

  // A window the books only reach part of would make any result look better or
  // worse than it was, so the records must go back to its first month.
  const [earlier] = await tx
    .select({ one: sql<number>`1` })
    .from(financialEntries)
    .where(and(...posted, ordinaryEntrySql(), lte(financialEntries.economicDate, lastDayOf(windows.comparison.from.slice(0, 7)))))
    .limit(1);

  let template: SummaryTemplate;
  let shortOf: MoneySummary["shortOf"] = null;
  let changePercent: number | null = null;
  let reason: MoneySummary["reason"] = null;
  const tripsTotal = trips === null ? 0 : trips.closed + trips.open;
  if (periodLines === 0) {
    template = "NOT_ENOUGH_DATA";
    shortOf = "ENTRIES";
  } else if (
    // Trips still on the road hold back the days that include today, never a past month.
    windows.period.to >= input.today &&
    measure === "PROFIT" &&
    trips !== null &&
    tripsTotal > 0 &&
    trips.closed * 2 < tripsTotal
  ) {
    template = "NOT_ENOUGH_DATA";
    shortOf = "CLOSED_TRIPS";
  } else if (earlier === undefined) {
    template = "FIRST_MONTH";
  } else {
    const change = current - previous;
    const size = change < 0n ? -change : change;
    changePercent = previous > 0n ? Number((size * 100n + previous / 2n) / previous) : null;
    const base = previous < 0n ? -previous : previous;
    const flat = change === 0n || (base > 0n && size * 100n <= BigInt(FLAT_PERCENT) * base);
    const better = measure === "PROFIT" ? change > 0n : change < 0n;
    template = flat ? "FLAT" : better ? "AHEAD" : "BEHIND";
    if (!flat) reason = await summaryReason(tx, auth, { measure, better, totals, byCategory });
  }

  return {
    template,
    measure,
    currentMinor: serializeMinor(current),
    comparisonMinor: serializeMinor(previous),
    revenueMinor: measure === "PROFIT" ? serializeMinor(totals.period.revenue) : null,
    changePercent,
    reason,
    shortOf,
    trips,
  };
}

/** The big change the money read alone can see: expenses at least `EXPENSES_UP_PERCENT` % above the comparison. */
async function loadExpensesUp(
  tx: TenantTx,
  posted: SQL[],
  { period, comparison }: { period: DateWindow; comparison: DateWindow },
): Promise<OverviewNoticeChange[]> {
  const spentIn = (window: DateWindow) =>
    sql<string>`coalesce(sum(${financialPostings.amountMinor}) filter (where ${within(window)}), 0)::text`;
  const [sums] = await tx
    .select({ spent: spentIn(period), before: spentIn(comparison) })
    .from(financialPostings)
    .innerJoin(financialEntries, entryJoin!)
    .where(
      and(
        ...posted,
        ordinaryEntrySql(),
        eq(financialEntries.direction, "EXPENSE"),
        or(within(period), within(comparison)),
      ),
    );
  const spent = BigInt(sums?.spent ?? "0");
  const before = BigInt(sums?.before ?? "0");
  if (before <= 0n || spent * 100n < before * BigInt(100 + EXPENSES_UP_PERCENT)) return [];
  return [
    {
      kind: "EXPENSES_UP",
      key: `EXPENSES_UP:${period.from}`,
      expenseMinor: serializeMinor(spent),
      comparisonExpenseMinor: serializeMinor(before),
      percent: Number(((spent - before) * 100n + before / 2n) / before),
    },
  ];
}

/**
 * The line that moved the result most in its direction: revenue (for profit)
 * or one expense category. Ahead looks for the biggest gain, behind for the
 * biggest drop; a line that moved the other way is never named.
 */
async function summaryReason(
  tx: TenantTx,
  auth: AuthContext,
  input: {
    measure: MoneySummary["measure"];
    better: boolean;
    totals: { period: Money; comparison: Money };
    byCategory: Map<string, { period: bigint; comparison: bigint }>;
  },
): Promise<MoneySummary["reason"]> {
  const { measure, better, totals, byCategory } = input;
  // Each candidate's effect on the result: more revenue helps, more expense hurts.
  const sign = better ? 1n : -1n;
  let best: { categoryId: string | null; change: bigint; effect: bigint } | null = null;
  if (measure === "PROFIT") {
    const change = totals.period.revenue - totals.comparison.revenue;
    if (change * sign > 0n) best = { categoryId: null, change, effect: change * sign };
  }
  for (const [categoryId, sums] of byCategory) {
    const change = sums.period - sums.comparison;
    const effect = -change * sign;
    if (effect > 0n && (best === null || effect > best.effect)) best = { categoryId, change, effect };
  }
  if (best === null) return null;
  if (best.categoryId === null) return { kind: "REVENUE", category: null, changeMinor: serializeMinor(best.change) };
  const [category] = await tx
    .select({ code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
    .from(categories)
    .where(and(eq(categories.workspaceId, auth.workspaceId), eq(categories.id, best.categoryId)));
  if (category === undefined) return null;
  return { kind: "CATEGORY", category, changeMinor: serializeMinor(best.change) };
}

interface TripFacts {
  closedTrips: number;
  openTrips: number;
  /** Per carrier: closed trips, known km, and trips with no km on its legs. */
  byVehicle: Map<string, { trips: number; km: number | null; withoutKm: number }>;
}

/**
 * Trips closed in the period (by the workspace's day) and trips open now,
 * scoped like the trips list. A trip counts for each vehicle that carried it,
 * PRIMARY or SUBSTITUTE, with its km by TRIP_KM_RULE (`tripKm`): the legs it
 * ran, else its odometer readings.
 */
async function loadTrips(
  tx: TenantTx,
  auth: AuthContext,
  branchId: string | undefined,
  period: DateWindow,
  timezone: string,
): Promise<TripFacts> {
  const scope = tripScope(auth, branchId);
  const closedInPeriod = closedTripsSql(scope, period, timezone);
  const [counts] = await tx
    .select({
      closed: sql<number>`count(*) filter (where ${closedInPeriod})::int`,
      open: sql<number>`count(*) filter (where ${activities.status} = 'OPEN')::int`,
    })
    .from(activities)
    .where(and(...scope));

  const byVehicle: TripFacts["byVehicle"] = new Map();
  for (const { assetId, km } of (await tripKm(tx, auth.workspaceId, closedInPeriod)).carried) {
    const facts = byVehicle.get(assetId) ?? { trips: 0, km: null, withoutKm: 0 };
    facts.trips += 1;
    if (km === null) facts.withoutKm += 1;
    else facts.km = (facts.km ?? 0) + km;
    byVehicle.set(assetId, facts);
  }

  return { closedTrips: counts?.closed ?? 0, openTrips: counts?.open ?? 0, byVehicle };
}

const tripScope = (auth: AuthContext, branchId: string | undefined): SQL[] => [
  readableTripSql(auth),
  ...(branchId === undefined ? [] : [eq(activities.branchId, branchId)]),
];

/** Closed trips in `scope` that ended in the period, by the workspace's day. */
const closedTripsSql = (scope: SQL[], period: DateWindow, timezone: string): SQL =>
  and(
    ...scope,
    eq(activities.status, "CLOSED"),
    sql`${tripEndedAtSql} >= ${dayStartSql(period.from, timezone)}`,
    sql`${tripEndedAtSql} < ${dayStartSql(addDays(period.to, 1), timezone)}`,
  )!;

/**
 * Every active vehicle of the caller's branches (narrowed by `branchId`), plus
 * any vehicle with money in the period, losses first.
 */
async function loadVehicles(
  tx: TenantTx,
  auth: AuthContext,
  branchId: string | undefined,
  money: Map<string, Money>,
  trips: TripFacts | null,
): Promise<NonNullable<FinanceOverviewResponse["vehicles"]>> {
  const fleet: SQL[] = [notInArray(assets.lifecycleStatus, [...DISPOSED])];
  if (auth.branchScope !== "ALL") fleet.push(inArray(assets.branchId, auth.branchScope));
  if (branchId !== undefined) fleet.push(eq(assets.branchId, branchId));
  const withMoney = [...money.keys()];
  const rows = await tx
    .select({
      id: assets.id,
      assetCode: assets.assetCode,
      registrationNumber: assets.registrationNumber,
      branchId: assets.branchId,
    })
    .from(assets)
    .where(
      and(
        eq(assets.workspaceId, auth.workspaceId),
        withMoney.length === 0 ? and(...fleet) : or(and(...fleet), inArray(assets.id, withMoney)),
      ),
    );

  return rows
    .map((asset) => {
      const sums = money.get(asset.id) ?? zero();
      const carried = trips?.byVehicle.get(asset.id);
      return {
        assetId: asset.id,
        assetCode: asset.assetCode,
        registrationNumber: asset.registrationNumber,
        branchId: asset.branchId,
        tripsClosed: trips === null ? null : (carried?.trips ?? 0),
        distanceKm: trips === null ? null : (carried?.km ?? null),
        tripsWithoutKm: trips === null ? null : (carried?.withoutKm ?? 0),
        hasEntries: money.has(asset.id),
        revenueMinor: serializeMinor(sums.revenue),
        expenseMinor: serializeMinor(sums.expense),
        profitMinor: serializeMinor(sums.revenue - sums.expense),
      };
    })
    .sort((a, b) => a.profitMinor - b.profitMinor || a.assetCode.localeCompare(b.assetCode));
}

const TOP_ROWS = 5;
const TOP_LOSSES = 3;

/** From the money that moved, not `expensesByCategory`: a store part changing place is no spending. */
export function topExpenses(changes: readonly OverviewChange[]): FinanceOverviewResponse["topExpenses"] {
  const spent = changes
    .flatMap(({ category, periodMinor }) =>
      category === null || periodMinor === 0 ? [] : [{ ...category, expenseMinor: periodMinor }],
    )
    .sort((a, b) => b.expenseMinor - a.expenseMinor || a.code.localeCompare(b.code));
  const rest = spent.slice(TOP_ROWS);
  return {
    categories: spent.slice(0, TOP_ROWS),
    rest:
      rest.length === 0
        ? null
        : { categoryCount: rest.length, expenseMinor: rest.reduce((sum, row) => sum + row.expenseMinor, 0) },
  };
}

/** `rows` come losses first. When few vehicles made money, more losses fill the list. */
export function topVehicles(
  rows: NonNullable<FinanceOverviewResponse["vehicles"]>,
): NonNullable<FinanceOverviewResponse["topVehicles"]> {
  const active = rows.filter((row) => row.revenueMinor !== 0 || row.expenseMinor !== 0);
  const losses = active.filter((row) => row.profitMinor < 0);
  const best = active.filter((row) => row.profitMinor >= 0).reverse();
  const lossRows = losses.slice(0, Math.max(TOP_LOSSES, TOP_ROWS - best.length));
  const named = [...lossRows, ...best.slice(0, TOP_ROWS - lossRows.length)];
  const names = new Set(named.map((row) => row.assetId));
  const others = active.filter((row) => !names.has(row.assetId));
  return {
    vehicles: named.map(({ assetId, assetCode, registrationNumber, expenseMinor, profitMinor }) => ({
      assetId,
      assetCode,
      registrationNumber,
      expenseMinor,
      profitMinor,
    })),
    others:
      others.length === 0
        ? null
        : {
            vehicleCount: others.length,
            expenseMinor: others.reduce((sum, row) => sum + row.expenseMinor, 0),
            profitMinor: others.reduce((sum, row) => sum + row.profitMinor, 0),
          },
  };
}

/**
 * Vehicle profit by the vehicle's branch, from the vehicle rows, so the two
 * always agree. Every open branch of the caller's (narrowed by `branchId`),
 * also one without a vehicle, plus any other branch of a listed vehicle.
 */
async function loadBranches(
  tx: TenantTx,
  auth: AuthContext,
  branchId: string | undefined,
  vehicles: NonNullable<FinanceOverviewResponse["vehicles"]>,
): Promise<NonNullable<FinanceOverviewResponse["branches"]>> {
  const open: SQL[] = [eq(branches.active, true)];
  if (auth.branchScope !== "ALL") open.push(inArray(branches.id, auth.branchScope));
  if (branchId !== undefined) open.push(eq(branches.id, branchId));
  const ids = [...new Set(vehicles.map((vehicle) => vehicle.branchId))];
  const rows = await tx
    .select({ id: branches.id, code: branches.code, name: branches.name })
    .from(branches)
    .where(and(eq(branches.workspaceId, auth.workspaceId), ids.length === 0 ? and(...open) : or(and(...open), inArray(branches.id, ids))));
  return rows
    .map((branch) => {
      const own = vehicles.filter((vehicle) => vehicle.branchId === branch.id);
      const sum = (pick: (vehicle: (typeof own)[number]) => number) =>
        serializeMinor(own.reduce((total, vehicle) => total + BigInt(pick(vehicle)), 0n));
      return {
        branchId: branch.id,
        code: branch.code,
        name: branch.name,
        vehicleCount: own.length,
        hasEntries: own.some((vehicle) => vehicle.hasEntries),
        revenueMinor: sum((vehicle) => vehicle.revenueMinor),
        expenseMinor: sum((vehicle) => vehicle.expenseMinor),
        vehicleProfitMinor: sum((vehicle) => vehicle.profitMinor),
      };
    })
    .sort((a, b) => b.vehicleProfitMinor - a.vehicleProfitMinor || a.code.localeCompare(b.code));
}

/** What the period's totals count, and what they leave out, over the same readable entries. */
async function loadGaps(tx: TenantTx, readable: SQL[], currency: string, period: DateWindow, comparison: DateWindow) {
  const inPeriod = within(period);
  const absolute = sql`abs(${financialEntries.amountMinor})`;
  const isPosted = inArray(financialEntries.status, [...ledgerEntryStatuses]);
  const waiting = and(eq(financialEntries.status, "SUBMITTED"), eq(financialEntries.currency, currency));
  const waitingIn = (direction: "REVENUE" | "EXPENSE") =>
    sql<string>`coalesce(sum(${absolute}) filter (where ${and(waiting, eq(financialEntries.direction, direction))}), 0)::text`;
  const missing = and(eq(financialEntries.currency, currency), entryEvidenceMissingSql());
  const [row] = await tx
    .select({
      postedEntries: sql<number>`count(*) filter (where ${and(isPosted, eq(financialEntries.currency, currency))})::int`,
      waitingCount: sql<number>`count(*) filter (where ${waiting})::int`,
      waitingRevenue: waitingIn("REVENUE"),
      waitingExpense: waitingIn("EXPENSE"),
      missingCount: sql<number>`count(*) filter (where ${missing})::int`,
      missingMinor: sql<string>`coalesce(sum(${absolute}) filter (where ${missing}), 0)::text`,
      otherCurrency: sql<number>`count(*) filter (where ${and(isPosted, ne(financialEntries.currency, currency))})::int`,
    })
    .from(financialEntries)
    // Entries counted are money that moved: never an allocation (#758).
    .where(and(...readable, inPeriod, ordinaryEntrySql()));
  const [before] = await tx
    .select({ postedEntries: sql<number>`count(*)::int` })
    .from(financialEntries)
    .where(and(...readable, within(comparison), isPosted, eq(financialEntries.currency, currency), ordinaryEntrySql()));
  const waitingRevenue = BigInt(row?.waitingRevenue ?? "0");
  const waitingExpense = BigInt(row?.waitingExpense ?? "0");
  return {
    postedEntries: row?.postedEntries ?? 0,
    comparisonPostedEntries: before?.postedEntries ?? 0,
    waitingApproval: {
      count: row?.waitingCount ?? 0,
      amountMinor: serializeMinor(waitingRevenue + waitingExpense),
      revenueMinor: serializeMinor(waitingRevenue),
      expenseMinor: serializeMinor(waitingExpense),
    },
    missingReceipt: { count: row?.missingCount ?? 0, amountMinor: serializeMinor(BigInt(row?.missingMinor ?? "0")) },
    otherCurrencyEntries: row?.otherCurrency ?? 0,
  };
}

/**
 * `GET /v1/finance/overview` (#660): the money every Overview shows. Gated
 * like the ledger, with the cashier let in for their branch's revenue and
 * expenses and no profit (`MONEY_OVERVIEW_READER_ROLES`); everyone else gets
 * 403. Rows are narrowed by `readableEntrySql`, so an administrator's figures
 * stop at their branches.
 */
export function registerFinanceOverviewReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/finance/overview",
      module: "FINANCE",
      roles: MONEY_OVERVIEW_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, modules, read }) => {
      const query = financeOverviewQuery.safeParse(req.query);
      if (!query.success) throw invalidRequest();
      const { range, branchId } = query.data;
      const body = await read((tx) => loadOverview(tx, auth, modules, range, branchId));
      return financeOverviewResponse.parse(body);
    },
  );
}
