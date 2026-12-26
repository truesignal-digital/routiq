import {
  COMING_UP_READER_ROLES,
  DASHBOARD_SERIES_DAYS_DEFAULT,
  type DashboardCard,
  type DashboardLayoutResponse,
  type FinanceOverviewResponse,
  type Role,
} from "@routiq/contracts";
import { activitiesQueryOptions } from "../activities/useActivities.js";
import { assetOverviewQueryOptions } from "../assets/useAssetOverview.js";
import { sessionStore } from "../auth/store.js";
import { canOpenEntriesList, showsDashboardOverview, showsFleetCard, showsOwnProblems, showsOwnTrips, showsToDoPage } from "../dashboard/cards.js";
import { offeredCards, standardLayout } from "../dashboard/layout-cards.js";
import { dashboardQueryOptions } from "../dashboard/useDashboard.js";
import { dashboardLayoutQueryOptions } from "../dashboard/useDashboardLayout.js";
import { comingUpQueryOptions, todoQueryOptions } from "../dashboard/useFleetAttention.js";
import { myDashboardsQueryOptions } from "../dashboard/useMyDashboards.js";
import { latestExpenses, MY_ENTRIES, MY_MISSING_RECEIPTS, MY_REFUSED } from "../finance/dashboard/EntriesCard.js";
import { MY_PROBLEMS } from "../finance/dashboard/MyProblems.js";
import { canReadMoneyOverview } from "../finance/permissions.js";
import { entriesQueryOptions } from "../finance/useEntries.js";
import { issueListParams, issuesQueryOptions } from "../maintenance/useMaintenance.js";
import { rangeFromParam, type OverviewRangeParam } from "../overview/range-params.js";
import { fleetUsageQueryOptions } from "../overview/useFleetUsage.js";
import { moneyOverviewQueryOptions } from "../overview/useMoneyOverview.js";
import { ambientBranchId } from "../shell/branch-context.js";
import { scopedParams } from "../shell/branch-scope.js";
import { ensure, ensureList, scope, settle, type LoaderArgs, type Scope } from "./scope.js";

/** Home for who reads no money at all: the fleet's counts. The pages under Home load their own. */
export async function home(args: LoaderArgs): Promise<void> {
  const { client, slug, me, branch } = await scope(args);
  if (canOpenEntriesList(me?.role, me?.enabledModules) || !showsFleetCard(me?.enabledModules)) return;
  await settle(ensure(client, dashboardQueryOptions(slug, DASHBOARD_SERIES_DAYS_DEFAULT, ambientBranchId(branch))));
}

interface RangeSearch {
  range?: OverviewRangeParam | undefined;
}

const readsCompanyMoney = (s: Scope) => showsDashboardOverview(s.me?.role, s.me?.enabledModules);

const moneyRead = (s: Scope, range: OverviewRangeParam | undefined) =>
  moneyOverviewQueryOptions(s.slug, rangeFromParam(range), ambientBranchId(s.branch));

const entriesRead = (s: Scope, params: Parameters<typeof entriesQueryOptions>[1]) =>
  ensureList(s.client, entriesQueryOptions(s.slug, scopedParams(params, s.branch)));

/** The money read, then the period's last expenses: they ask for the dates the read answers with. */
async function moneyAndLatest(s: Scope, range: OverviewRangeParam | undefined): Promise<void> {
  const options = moneyRead(s, range);
  await ensure(s.client, options);
  const overview = s.client.getQueryData<FinanceOverviewResponse>(options.queryKey);
  if (overview !== undefined) await entriesRead(s, latestExpenses(overview.period));
}

/** Once the arrangement and the money are read, what each card on the page reads for itself. */
async function boardReads(s: Scope, range: OverviewRangeParam | undefined, username: string | undefined): Promise<void> {
  const { role, enabledModules } = s.me ?? {};
  const layout = dashboardLayoutQueryOptions(s.slug, username);
  const money = moneyRead(s, range);
  await settle(ensure(s.client, layout), ensure(s.client, money));
  const overview = s.client.getQueryData<FinanceOverviewResponse>(money.queryKey);
  const offered = offeredCards({ role, enabledModules, overview });
  const arranged = s.client.getQueryData<DashboardLayoutResponse>(layout.queryKey)?.cards ?? standardLayout(role);
  const has = (card: DashboardCard) => offered.includes(card) && arranged.some((placed) => placed.card === card);
  await settle(
    has("latest") && overview !== undefined && entriesRead(s, latestExpenses(overview.period)),
    (has("trucks") || has("fleet")) && ensure(s.client, assetOverviewQueryOptions(s.slug, scopedParams({}, s.branch))),
    has("comingUp") && ensure(s.client, comingUpQueryOptions(s.slug, 14)),
    has("fleet") && ensure(s.client, fleetUsageQueryOptions(s.slug, rangeFromParam(range), ambientBranchId(s.branch))),
  );
}

/**
 * Home: the company's page for who reads its money, their own work for a
 * cashier or a driver. The page draws every card in its place before its
 * figures (#883), so the reads start here and nothing waits for them, but the
 * list that says which saved dashboard the address means.
 */
export async function dashboardOverview(
  args: LoaderArgs & { deps: RangeSearch & { dashboard?: string | undefined } },
): Promise<void> {
  const s = await scope(args);
  const { role, enabledModules } = s.me ?? {};
  if (readsCompanyMoney(s)) {
    const saved = args.deps.dashboard !== undefined;
    void settle(
      saved ? ensure(s.client, moneyRead(s, args.deps.range)) : boardReads(s, args.deps.range, sessionStore.getActive()?.username),
      ensure(s.client, todoQueryOptions(s.slug)),
      role !== "DIRECTOR" && entriesRead(s, MY_REFUSED),
      saved && ensure(s.client, comingUpQueryOptions(s.slug, 14)),
      saved &&
        showsFleetCard(enabledModules) &&
        ensure(s.client, assetOverviewQueryOptions(s.slug, scopedParams({}, s.branch))),
    );
    const dashboards = settle(ensure(s.client, myDashboardsQueryOptions(s.slug)));
    if (saved) await dashboards;
    return;
  }
  if (!canOpenEntriesList(role, enabledModules)) return;
  void settle(
    role === "CASHIER" && ensure(s.client, todoQueryOptions(s.slug)),
    entriesRead(s, MY_REFUSED),
    entriesRead(s, MY_ENTRIES),
    entriesRead(s, MY_MISSING_RECEIPTS),
    showsOwnTrips(role, enabledModules) && ensureList(s.client, activitiesQueryOptions(s.slug, scopedParams({}, s.branch))),
    showsOwnProblems(role, enabledModules) &&
      ensureList(s.client, issuesQueryOptions(s.slug, scopedParams(issueListParams(MY_PROBLEMS), s.branch))),
  );
}

/** To do: every row, the whole Branch Scope, and what falls due next. */
export async function dashboardTodo(args: LoaderArgs): Promise<void> {
  const s = await scope(args);
  const { role, enabledModules } = s.me ?? {};
  if (role === undefined || !showsToDoPage(role, enabledModules)) return;
  await settle(
    ensure(s.client, todoQueryOptions(s.slug)),
    (COMING_UP_READER_ROLES as readonly Role[]).includes(role) && ensure(s.client, comingUpQueryOptions(s.slug, 14)),
  );
}

/** Profit by vehicle and by branch: the money read for the period. */
export async function dashboardMoney(args: LoaderArgs & { deps: RangeSearch }): Promise<void> {
  const s = await scope(args);
  if (!readsCompanyMoney(s)) return;
  await settle(ensure(s.client, moneyRead(s, args.deps.range)));
}

/** Money › Overview: the money read, its last expenses, and what waits about money. */
export async function moneyOverview(args: LoaderArgs & { deps: RangeSearch }): Promise<void> {
  const s = await scope(args);
  if (!canReadMoneyOverview(s.me?.role, s.me?.enabledModules)) return;
  await settle(moneyAndLatest(s, args.deps.range), ensure(s.client, todoQueryOptions(s.slug)));
}

/** The dashboards the reader arranged. */
export async function myDashboards(args: LoaderArgs): Promise<void> {
  const s = await scope(args);
  if (!readsCompanyMoney(s)) return;
  await settle(ensure(s.client, myDashboardsQueryOptions(s.slug)));
}
