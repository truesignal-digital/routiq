import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import type { AssetOverview, FinanceOverviewResponse, FleetUsageResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useAssetOverview } from "@/assets/useAssetOverview.js";
import { FilterChips } from "@/components/filter-chips";
import { MetricStrip, metricTiles, moneyMetric, type MetricTile } from "@/components/metric-strip.js";
import { CompareBars } from "@/components/overview/compare-bars.js";
import { OverviewSummary } from "@/components/overview/overview-summary.js";
import { ToDoList } from "@/components/overview/to-do-list.js";
import { ErrorState } from "@/components/page";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { comingUpLine, ComingUpIcon, todoItem } from "@/dashboard/attention-words.js";
import { dashboardTabSearch, rangeFromParam, type DashboardRangeParam } from "@/dashboard/tabs.js";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInvalidateMyDashboards, useMyDashboards } from "@/dashboard/useMyDashboards.js";
import {
  chosenDashboard,
  DASHBOARD_WIDGETS,
  dashboardParam,
  dashboardsFor,
  widgetVisible,
  type DashboardLayout,
  type DashboardParam,
  type DashboardRow,
  type DashboardWidget,
  type RowLayout,
} from "@/dashboard/widgets.js";

// The editor and its drag-and-drop load only when someone edits (#770 slice 2).
const DashboardEditor = lazy(() =>
  import("@/dashboard/DashboardEditor.js").then((module) => ({ default: module.DashboardEditor })),
);
import { useComingUp, useTodo } from "@/dashboard/useFleetAttention.js";
import { BranchProfitBars, BranchProfitTable, branchRows } from "@/finance/dashboard/BranchProfit.js";
import { profitBridge } from "@/finance/dashboard/bridge.js";
import { MoneyMonthsChart } from "@/finance/dashboard/MoneyMonthsChart.js";
import { dashboardMode, vehicleRows, vehiclesAtALoss, type DashboardMode } from "@/finance/dashboard/money-view.js";
import { ProfitBridge } from "@/finance/dashboard/ProfitBridge.js";
import { CompanyLinesList, VehicleProfitTable, VehiclesAtALoss } from "@/finance/dashboard/VehicleProfit.js";
import { useFleetUsage } from "@/overview/useFleetUsage.js";
import { moneySummaryText } from "@/overview/money-summary.js";
import { SummaryStatusBadge } from "@/overview/SummaryStatusBadge.js";
import { useMoneyOverview } from "@/overview/useMoneyOverview.js";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { currencyUnit, formatMoney, formatPercent, localizedLabel, profitOrLoss } from "@/lib/format.js";
import { contributes } from "@/modules/manifest.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";
import { windowLabel } from "@/overview/window-label.js";
import { changeHint } from "./FinanceOverviewScreen.js";

/** Vehicle rows on the Overview's card; the tab lists every one. */
const OVERVIEW_VEHICLE_ROWS = 5;

const RANGE_CHIPS = [
  { key: "month", param: undefined },
  { key: "3-months", param: "3-months" },
  { key: "12-months", param: "12-months" },
] as const satisfies readonly { key: string; param: DashboardRangeParam | undefined }[];

type Translate = ReturnType<typeof useTranslation>["t"];

/** The money read for the range in the address and the shell's branch, with what every tab derives from it. */
function useDashboardMoney() {
  const search: { range?: DashboardRangeParam | undefined; dashboard?: DashboardParam | undefined } = useSearch({
    strict: false,
  });
  const query = useMoneyOverview(rangeFromParam(search.range));
  const branchId = useAmbientBranchId();
  const overview = query.data;
  return { query, overview, branchId, mode: dashboardMode(overview), range: search.range, board: search.dashboard };
}

function useWindows(overview: FinanceOverviewResponse | undefined) {
  const { i18n } = useTranslation();
  if (overview === undefined) return undefined;
  const language = i18n.resolvedLanguage;
  return {
    period: windowLabel(overview.period, overview.range, language),
    comparison: windowLabel(overview.comparison, overview.range, language),
    periodShort: windowLabel(overview.period, overview.range, language, "short"),
    comparisonShort: windowLabel(overview.comparison, overview.range, language, "short"),
  };
}

/** The range picker and the window it reads, the same on every money tab; changing it keeps the tab. */
function RangeBar({
  overview,
  range,
  board,
}: {
  overview: FinanceOverviewResponse | undefined;
  range: DashboardRangeParam | undefined;
  /** The Overview's chosen dashboard, kept when the range changes. */
  board?: DashboardParam | undefined;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const windows = useWindows(overview);
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <FilterChips
        label={t("finance.overview.range.label")}
        value={range ?? "month"}
        options={RANGE_CHIPS.map((option) => ({ key: option.key, label: t(`finance.overview.range.${option.key}`) }))}
        onChange={(key) => {
          const option = RANGE_CHIPS.find((candidate) => candidate.key === key);
          void navigate({ to: pathname, search: dashboardTabSearch(option?.param, board) });
        }}
      />
      {windows !== undefined && (
        <p data-slot="dashboard-period" className="text-sm text-muted-foreground">
          {t("finance.overview.period", { period: windows.period, comparison: windows.comparison })}
        </p>
      )}
    </div>
  );
}

function OverviewError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation();
  return <ErrorState message={t("dashboard.loadFailed")} retryLabel={t("home.retry")} onRetry={onRetry} />;
}

/**
 * Dashboard › Overview (#666, dashboards.html#home): are we making money, what
 * changed it, what needs me. Branch and range change every widget except To
 * do and Coming up, which count the whole Branch Scope. A company with no
 * revenue (an internal fleet) sees its expenses and costs, never a profit.
 *
 * The Overview shows one of the ready-made dashboards (#770): rows of widgets
 * from `dashboard/widgets.ts`, Company first, each with only the widgets the
 * viewer may see. The choice rides in the address beside the range.
 */
export function DashboardOverviewTab() {
  const me = useMeContext();
  const money = useDashboardMoney();
  const windows = useWindows(money.overview);
  const mine = useMyDashboards();
  const offered = dashboardsFor(me?.role, me?.enabledModules, mine.data?.dashboards);
  const board = chosenDashboard(offered, money.board);
  const [editing, setEditing] = useState<"change" | "new" | null>(null);
  const navigate = useNavigate();
  const invalidate = useInvalidateMyDashboards();
  const { t } = useTranslation();
  // role-config: the widgets this viewer may place are the ones they may see.
  const available = DASHBOARD_WIDGETS.filter((widget) => widgetVisible(widget, me?.role, me?.enabledModules));

  const show = (key: string) =>
    void navigate({
      to: "/",
      search: (previous: { range?: DashboardRangeParam | undefined }) => dashboardTabSearch(previous.range, dashboardParam(key)),
    });

  if (editing !== null && board !== undefined) {
    const changing = editing === "change" ? board : undefined;
    const readyName = board.ready === undefined ? undefined : t(`dashboard.switcher.${board.ready}`);
    return (
      <div data-slot="dashboard-overview" data-dashboard={board.key} className="flex flex-col gap-5">
        <Suspense fallback={<Skeleton className="h-64 w-full" />}>
          <DashboardEditor
            key={`${editing}-${board.key}`}
            mine={changing?.mine}
            rows={changing?.rows ?? []}
            name={
              editing === "new"
                ? t("dashboard.editor.newName")
                : t("dashboard.editor.copyName", { name: readyName ?? board.mine?.name ?? "" })
            }
            available={available}
            onSaved={(id) => {
              void invalidate().then(() => show(id));
              setEditing(null);
            }}
            onRemoved={() => {
              void invalidate().then(() => show("company"));
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
          />
        </Suspense>
      </div>
    );
  }

  return (
    <div
      data-slot="dashboard-overview"
      data-mode={money.mode}
      data-dashboard={board?.key}
      className="flex flex-col gap-5"
    >
      {board !== undefined && (
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          {offered.length > 1 ? <DashboardSwitcher offered={offered} chosen={board.key} onChoose={show} /> : <span />}
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" onClick={() => setEditing("change")}>
              <Pencil data-icon="inline-start" aria-hidden />
              {t("dashboard.editor.edit")}
            </Button>
            <Button variant="outline" onClick={() => setEditing("new")}>
              <Plus data-icon="inline-start" aria-hidden />
              {t("dashboard.editor.new")}
            </Button>
          </div>
        </div>
      )}
      <RangeBar overview={money.overview} range={money.range} board={money.board} />
      {money.query.isError && <OverviewError onRetry={() => void money.query.refetch()} />}
      {board?.rows.map((row) => (
        <WidgetRow key={row.widgets.map((placement) => placement.widget).join("-")} row={row} money={money} windows={windows} />
      ))}
    </div>
  );
}

/** The ready-made dashboards, then the viewer's own, as chips; choosing one keeps the range. */
function DashboardSwitcher({
  offered,
  chosen,
  onChoose,
}: {
  offered: readonly DashboardLayout[];
  chosen: string;
  onChoose: (key: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-slot="dashboard-switcher" className="min-w-0">
      <FilterChips
        label={t("dashboard.switcher.label")}
        value={chosen}
        options={offered.map((layout) => ({
          key: layout.key,
          label: layout.ready !== undefined ? t(`dashboard.switcher.${layout.ready}`) : (layout.mine?.name ?? ""),
        }))}
        // From the address as it is, not as rendered: a range chosen a moment ago may not have drawn yet.
        onChange={onChoose}
      />
    </div>
  );
}

/** Each row layout's columns on a wide screen, spelled whole so Tailwind sees them (dashboards.html). */
const ROW_CLASS: Record<Exclude<RowLayout, "full">, string> = {
  lead: "lg:grid-cols-[1.35fr_1fr]",
  halves: "lg:grid-cols-2",
  thirds: "lg:grid-cols-3",
};

type DashboardMoney = ReturnType<typeof useDashboardMoney>;
type Windows = ReturnType<typeof useWindows>;

/** One row of widgets: a single widget stands alone, several share the row's columns. */
function WidgetRow({ row, money, windows }: { row: DashboardRow; money: DashboardMoney; windows: Windows }) {
  const [only] = row.widgets;
  if (row.layout === "full" && only !== undefined) {
    return <DashboardWidgetView widget={only.widget} money={money} windows={windows} />;
  }
  return (
    <div data-row={row.layout} className={cn("grid gap-4", row.layout !== "full" && ROW_CLASS[row.layout])}>
      {row.widgets.map((placement) => (
        <div
          key={placement.widget}
          data-widget={placement.widget}
          className={cn("flex min-w-0 flex-col *:flex-1", placement.phoneFirst && "order-first lg:order-none")}
        >
          <DashboardWidgetView widget={placement.widget} money={money} windows={windows} />
        </div>
      ))}
    </div>
  );
}

function DashboardWidgetView({ widget, money, windows }: { widget: DashboardWidget; money: DashboardMoney; windows: Windows }) {
  switch (widget) {
    case "summary":
      return <SummaryWidget money={money} windows={windows} />;
    case "why":
      return <WhyWidget money={money} windows={windows} />;
    case "todo":
      return <TodoWidget />;
    case "vehicles":
      return <VehiclesWidget money={money} windows={windows} />;
    case "months":
      return <MonthsWidget money={money} />;
    case "branches":
      return <BranchesWidget money={money} windows={windows} />;
    case "comingUp":
      return <ComingUpCard />;
  }
}

/** The summary sentence over the tiles: revenue, expenses, profit and the fleet. */
function SummaryWidget({ money, windows }: { money: DashboardMoney; windows: Windows }) {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const { query, overview, mode, range } = money;
  // role-config: the vehicles tile is the Vehicles module's, as on Home.
  const showFleet = contributes("homeCards", "assets", me?.enabledModules);
  // The Trucks Overview's read, so both tiles show one count (#699).
  const fleet = useAssetOverview(showFleet);
  // Cost per km for the same range: a fleet figure, read with the fleet (#668).
  const usage = useFleetUsage(rangeFromParam(range), showFleet);
  const words = overview === undefined ? undefined : moneySummaryText(overview, t, i18n.resolvedLanguage);
  return (
    <OverviewSummary
      page="dashboard"
      notice={overview?.notice}
      sentence={words?.sentence}
      details={words?.details}
      badge={words === undefined ? undefined : <SummaryStatusBadge {...words.badge} />}
      expensesUp={words?.expensesUp}
      counted={overview === undefined ? null : <CountedLine overview={overview} mode={mode} />}
    >
      <OverviewTiles
        overview={overview}
        mode={mode}
        fleet={showFleet ? fleet.data : undefined}
        showFleet={showFleet}
        usage={showFleet ? usage.data : undefined}
        isPending={query.isPending || (showFleet && fleet.isPending)}
        isError={query.isError}
        comparisonShort={windows?.comparisonShort}
      />
    </OverviewSummary>
  );
}

/** What changed the result: the profit bridge, or the categories that moved without revenue. */
function WhyWidget({ money, windows }: { money: DashboardMoney; windows: Windows }) {
  const { t } = useTranslation();
  const { overview, mode } = money;
  const steps = overview === undefined || mode !== "profit" ? undefined : profitBridge(overview);
  return (
    <Card data-slot="dashboard-why">
      <CardHeader>
        <CardTitle>{t(mode === "profit" ? "dashboard.bridge.title" : "dashboard.categories.title")}</CardTitle>
        <CardDescription>
          {windows === undefined || overview === undefined
            ? t(mode === "profit" ? "dashboard.bridge.question" : "dashboard.categories.question")
            : t(mode === "profit" ? "dashboard.bridge.description" : "dashboard.categories.description", {
                comparison: windows.comparisonShort,
                period: windows.periodShort,
                currency: currencyUnit(overview.currency),
              })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {overview === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : steps !== undefined && windows !== undefined ? (
          <ProfitBridge
            steps={steps}
            currency={overview.currency}
            periodLabel={windows.periodShort}
            comparisonLabel={windows.comparisonShort}
          />
        ) : (
          <CategoryChanges overview={overview} windows={windows} />
        )}
      </CardContent>
    </Card>
  );
}

/** The first To do rows across the whole Branch Scope, with a link to all of them. */
function TodoWidget() {
  const { t, i18n } = useTranslation();
  const todo = useTodo();
  return (
    <Card data-slot="dashboard-todo-card">
      <CardHeader>
        <CardTitle>{t("dashboard.todo.title")}</CardTitle>
        <CardDescription>{t("dashboard.todo.description")}</CardDescription>
        {todo.data !== undefined && todo.data.totalCount > 0 && (
          <CardAction>
            <CardLink to="/to-do">{t("dashboard.todo.seeAll", { count: todo.data.totalCount })}</CardLink>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {todo.isError ? (
          <ErrorState
            message={t("dashboard.todo.loadFailed")}
            retryLabel={t("home.retry")}
            onRetry={() => void todo.refetch()}
          />
        ) : todo.data === undefined ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <ToDoList
            items={todo.data.rows.map((row) => todoItem(row, t, i18n.resolvedLanguage))}
            empty={t("dashboard.todo.empty")}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** Each vehicle's result, losses first; on a phone only the vehicles at a loss. */
function VehiclesWidget({ money, windows }: { money: DashboardMoney; windows: Windows }) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const { overview, branchId, mode, range } = money;
  const rows = overview === undefined ? [] : vehicleRows(overview, branchId);
  return (
    <Card data-slot="dashboard-vehicles-card">
      <CardHeader>
        <CardTitle>
          {t(isMobile && mode === "profit" ? "dashboard.vehicles.atALossTitle" : `dashboard.vehicles.title.${mode}`)}
        </CardTitle>
        <CardDescription>
          {windows === undefined
            ? null
            : t(`dashboard.vehicles.description.${mode}`, { period: windows.periodShort })}
        </CardDescription>
        <CardAction>
          <CardLink to="/profit-by-vehicle" range={range} board={money.board}>
            {t("dashboard.openTab")}
          </CardLink>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {overview === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : overview.vehicles === null ? (
          <p className="py-2 text-sm text-muted-foreground">{t("dashboard.vehicles.unavailable")}</p>
        ) : isMobile && mode === "profit" ? (
          <VehiclesAtALoss rows={vehiclesAtALoss(rows)} currency={overview.currency} />
        ) : (
          <>
            <VehicleProfitTable
              overview={overview}
              rows={rows}
              mode={mode}
              limit={isMobile ? 3 : OVERVIEW_VEHICLE_ROWS}
            />
            {!isMobile && (
              <CompanyLinesList overview={overview} rows={rows} mode={mode} branchChosen={branchId !== undefined} />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Revenue and expenses, month by month. */
function MonthsWidget({ money }: { money: DashboardMoney }) {
  const { t } = useTranslation();
  const { overview, mode } = money;
  return (
    <Card data-slot="dashboard-months">
      <CardHeader>
        <CardTitle>{t(`dashboard.months.title.${mode}`)}</CardTitle>
        <CardDescription>{t(`dashboard.months.description.${mode}`, { currency: currencyUnit(overview?.currency) })}</CardDescription>
        <CardAction>
          <CardLink to="/finance">{t("dashboard.months.open")}</CardLink>
        </CardAction>
      </CardHeader>
      <CardContent>
        {overview === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <MoneyMonthsChart series={overview.series} currency={overview.currency} mode={mode} />
        )}
      </CardContent>
    </Card>
  );
}

/** Vehicle profit by branch, company costs left out and named. */
function BranchesWidget({ money, windows }: { money: DashboardMoney; windows: Windows }) {
  const { t } = useTranslation();
  const { overview, branchId, mode, range } = money;
  return (
    <Card data-slot="dashboard-branches-card">
      <CardHeader>
        <CardTitle>{t(`dashboard.branches.title.${mode}`)}</CardTitle>
        <CardDescription>
          {windows === undefined || overview === undefined
            ? null
            : t(`dashboard.branches.description.${mode}`, { period: windows.periodShort, currency: currencyUnit(overview.currency) })}
        </CardDescription>
        <CardAction>
          <CardLink to="/profit-by-branch" range={range} board={money.board}>
            {t("dashboard.openTab")}
          </CardLink>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {overview === undefined ? (
          <Skeleton className="h-32 w-full" />
        ) : overview.branches === null ? (
          <p className="py-2 text-sm text-muted-foreground">{t("dashboard.vehicles.unavailable")}</p>
        ) : (
          <>
            <BranchProfitBars rows={branchRows(overview, branchId)} currency={overview.currency} mode={mode} />
            <CompanyCostsNote overview={overview} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** A card header's link to the page behind it; the money tabs keep the range. */
function CardLink({
  to,
  range,
  board,
  children,
}: {
  to: string;
  range?: DashboardRangeParam | undefined;
  /** The Overview's dashboard, so the tab's own Overview link brings the reader back to it (#770). */
  board?: DashboardParam | undefined;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      search={dashboardTabSearch(range, board)}
      className="text-sm font-medium whitespace-nowrap underline-offset-4 hover:underline"
    >
      {children}
    </Link>
  );
}

/**
 * Revenue, expenses, profit and the vehicles that can drive, each against the
 * same days of the comparison window; an internal fleet gets expenses, vehicle
 * costs and company costs instead. Four tiles: two by two on a phone.
 */
function OverviewTiles({
  overview,
  mode,
  fleet,
  showFleet,
  usage,
  isPending,
  isError,
  comparisonShort,
}: {
  overview: FinanceOverviewResponse | undefined;
  mode: DashboardMode;
  fleet: AssetOverview | undefined;
  showFleet: boolean;
  /** The km read for the range; its money is null when Trips or Money is off. */
  usage: FleetUsageResponse | undefined;
  isPending: boolean;
  isError: boolean;
  comparisonShort: string | undefined;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const currency = overview?.currency ?? "XAF";
  const economicMonth = overview?.range === "THIS_MONTH" ? overview.period.from.slice(0, 7) : undefined;
  const moved = (current: number, previous: number) =>
    comparisonShort === undefined ? undefined : changeHint(current, previous, comparisonShort, currency, t, language);

  const moneyTile = (
    id: string,
    label: string,
    current: number | undefined,
    previous: number | undefined,
    link?: MetricTile["link"],
  ): MetricTile => {
    const hint = current === undefined || previous === undefined ? undefined : moved(current, previous);
    return {
      id,
      label,
      ...moneyMetric(current, currency),
      ...(hint === undefined ? {} : { hint }),
      ...(link === undefined ? {} : { link }),
    };
  };
  const entriesLink = (direction: "EXPENSE" | "REVENUE") => ({
    to: "/finance/entries",
    search: { status: "LEDGER", direction, economicMonth },
  });

  const tiles: MetricTile[] = [];
  const company = overview?.companyProfit;
  if (mode === "profit") {
    tiles.push(
      moneyTile("revenue", t("dashboard.tiles.revenue"), overview?.period.revenueMinor, overview?.comparison.revenueMinor, entriesLink("REVENUE")),
      moneyTile("expenses", t("dashboard.tiles.expenses"), overview?.period.expenseMinor, overview?.comparison.expenseMinor, entriesLink("EXPENSE")),
      profitTile(overview, comparisonShort, t, language),
    );
  } else {
    const vehicleCost = (window: "period" | "comparison") =>
      overview === undefined || company == null
        ? undefined
        : overview[window].expenseMinor - company[window].companyCostsMinor;
    tiles.push(
      moneyTile("expenses", t("dashboard.tiles.expenses"), overview?.period.expenseMinor, overview?.comparison.expenseMinor, entriesLink("EXPENSE")),
      moneyTile("vehicleCosts", t("dashboard.tiles.vehicleCosts"), vehicleCost("period"), vehicleCost("comparison")),
      moneyTile(
        "companyCosts",
        t("dashboard.tiles.companyCosts"),
        company?.period.companyCostsMinor,
        company?.comparison.companyCostsMinor,
      ),
    );
  }
  if (usage?.money != null) tiles.push(costPerKmTile(usage, usage.money, comparisonShort, t, language));
  if (showFleet) {
    const cannotDrive = fleet === undefined ? 0 : fleet.total - fleet.canDrive;
    tiles.push({
      id: "canDrive",
      label: t("dashboard.tiles.canDrive"),
      value: fleet === undefined ? null : t("dashboard.tiles.canDriveValue", { count: fleet.canDrive, total: fleet.total }),
      ...(fleet === undefined
        ? {}
        : {
            hint:
              fleet.total === 0
                ? t("dashboard.tiles.noneInFleet")
                : cannotDrive > 0
                  ? t("dashboard.tiles.cannotDrive", { count: cannotDrive })
                  : t("dashboard.tiles.allCanDrive"),
          }),
      tone: cannotDrive > 0 ? "warning" : "neutral",
      link: { to: "/assets" },
    });
  }
  const strip = metricTiles(tiles);
  if (strip === undefined) return null;
  return <MetricStrip tiles={strip} isPending={isPending} isError={isError} />;
}

/**
 * Cost per km (dashboards.html#home): expenses ÷ km over the vehicles whose
 * both are known, against the comparison window (an increase is the bad
 * way). Without a comparison it says whose km are known instead.
 */
function costPerKmTile(
  usage: FleetUsageResponse,
  money: NonNullable<FleetUsageResponse["money"]>,
  comparisonShort: string | undefined,
  t: Translate,
  language: string | undefined,
): MetricTile {
  const current = money.period.costPerKmMinor;
  const previous = money.comparison.costPerKmMinor;
  const amount = moneyMetric(current, money.currency);
  const known = usage.km?.period;
  const hint =
    current !== null && previous !== null && comparisonShort !== undefined
      ? changeHint(current, previous, comparisonShort, money.currency, t, language)
      : known === undefined
        ? undefined
        : t("overview.usage.kmKnown", { known: known.knownVehicles, total: known.vehicles });
  return {
    id: "cost-per-km",
    label: t("dashboard.tiles.costPerKm"),
    ...amount,
    ...(amount.unit === undefined ? {} : { unit: t("dashboard.tiles.perKmUnit", { unit: amount.unit }) }),
    ...(hint === undefined ? {} : { hint }),
    info: t("dashboard.tiles.costPerKmInfo", { count: money.period.vehicles }),
  };
}

/** "Profit 1 870 000 XAF · ▼ 100 000 vs Sep 1–9 · 20% of revenue"; a loss is called a loss. */
function profitTile(
  overview: FinanceOverviewResponse | undefined,
  comparisonShort: string | undefined,
  t: Translate,
  language: string | undefined,
): MetricTile {
  const current = overview?.period.profitMinor ?? undefined;
  const previous = overview?.comparison.profitMinor ?? undefined;
  const currency = overview?.currency ?? "XAF";
  const result = current === undefined ? undefined : profitOrLoss(current, { currency });
  const base: MetricTile = {
    id: "profit",
    label: result?.label ?? t("common.profit"),
    ...moneyMetric(current === undefined ? undefined : Math.abs(current), currency),
    ...(result?.kind === "loss" ? { tone: "warning" as const } : {}),
    link: { to: "/finance" },
  };
  if (current === undefined || previous === undefined || overview === undefined || comparisonShort === undefined) return base;
  const change =
    current === previous
      ? t("finance.overview.change.same", { period: comparisonShort })
      : t("finance.overview.change.moved", {
          arrow: current > previous ? "▲" : "▼",
          change: formatMoney(Math.abs(current - previous), { currency }),
          period: comparisonShort,
        });
  const revenue = overview.period.revenueMinor;
  if (revenue <= 0) return { ...base, hint: change };
  const share = formatPercent(Math.round((Math.abs(current) / revenue) * 100), language);
  return { ...base, hint: t("dashboard.tiles.profitHint", { change, share }) };
}

/**
 * What the figures are and what they leave out: profit is what was recorded
 * in ROUTIQ, then what was counted and what was not yet, so a missing receipt
 * or an open trip never passes for a complete month.
 */
function CountedLine({ overview, mode }: { overview: FinanceOverviewResponse; mode: DashboardMode }) {
  const { t } = useTranslation();
  const { counted, notCounted, currency } = overview;
  // The month the list can name, as the Money tile's link does; other ranges open every missing receipt.
  const economicMonth = overview.range === "THIS_MONTH" ? overview.period.from.slice(0, 7) : undefined;
  const sentences = [
    mode === "profit" ? t("dashboard.counted.profitMeans") : null,
    counted.closedTrips === null
      ? t("finance.overview.counted.posted", { count: counted.postedEntries })
      : t("dashboard.counted.postedAndTrips", { count: counted.postedEntries, closed: counted.closedTrips }),
    notCounted.waitingApproval.count > 0
      ? t("finance.overview.counted.waiting", {
          count: notCounted.waitingApproval.count,
          amount: formatMoney(notCounted.waitingApproval.amountMinor, { currency }),
        })
      : null,
    notCounted.openTrips !== null && notCounted.openTrips > 0
      ? t("finance.overview.counted.openTrips", { count: notCounted.openTrips })
      : null,
    notCounted.otherCurrencyEntries > 0
      ? t("finance.overview.counted.otherCurrency", { count: notCounted.otherCurrencyEntries })
      : null,
  ].filter((sentence): sentence is string => sentence !== null);
  return (
    <>
      <span data-slot="dashboard-counted">{sentences.join(" ")}</span>
      {notCounted.missingReceipt.count > 0 && (
        <span data-slot="dashboard-missing-receipt" className="block basis-full">
          {/* The rows it counts, like the Money tile and the Entries chip (#777). */}
          <Link
            to="/finance/entries"
            search={{ evidence: "MISSING", economicMonth }}
            className="underline underline-offset-4 hover:text-foreground"
          >
            {t("finance.overview.counted.missingReceipt", { count: notCounted.missingReceipt.count })}
          </Link>
        </span>
      )}
    </>
  );
}

/** The internal fleet's "why": each expense category against the comparison window. */
function CategoryChanges({
  overview,
  windows,
}: {
  overview: FinanceOverviewResponse;
  windows: ReturnType<typeof useWindows>;
}) {
  const { t, i18n } = useTranslation();
  const rows = overview.expensesByCategory.map((category) => ({
    key: category.code,
    label: localizedLabel(category, i18n.resolvedLanguage),
    value: category.period.expenseMinor,
    comparison: category.comparison.expenseMinor,
  }));
  if (rows.length === 0) return <p className="py-2 text-sm text-muted-foreground">{t("finance.overview.categories.empty")}</p>;
  return (
    <CompareBars
      rows={rows}
      format={(minor) => formatMoney(minor, { currency: overview.currency })}
      periodLabel={windows?.period ?? ""}
      comparisonLabel={windows?.comparison ?? ""}
      comparisonText={(amount) => t("finance.overview.categories.versus", { amount })}
      otherLabel={(count) => t("finance.overview.categories.other", { count })}
    />
  );
}

/** Company costs stay out of the branch figures, and the card says so with the amount. */
function CompanyCostsNote({ overview }: { overview: FinanceOverviewResponse }) {
  const { t } = useTranslation();
  const costs = overview.companyProfit?.period.companyCostsMinor;
  if (costs === undefined) return null;
  return (
    <p data-slot="company-costs-note" className="text-xs text-muted-foreground">
      {t("dashboard.branches.companyCostsNote", { amount: formatMoney(costs, { currency: overview.currency }) })}
    </p>
  );
}

/** What falls due in the next 14 days, across the whole Branch Scope, and what ROUTIQ could not count. */
function ComingUpCard() {
  const { t, i18n } = useTranslation();
  const comingUp = useComingUp(14);
  const data = comingUp.data;
  return (
    <Card data-slot="dashboard-coming-up">
      <CardHeader>
        <CardTitle>{t("dashboard.comingUp.title")}</CardTitle>
        <CardDescription>{t("dashboard.comingUp.description", { days: 14 })}</CardDescription>
      </CardHeader>
      <CardContent>
        {comingUp.isError ? (
          <ErrorState
            message={t("dashboard.comingUp.loadFailed")}
            retryLabel={t("home.retry")}
            onRetry={() => void comingUp.refetch()}
          />
        ) : data === undefined ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <>
            {data.rows.length === 0 ? (
              <p className="py-2 text-sm text-muted-foreground">{t("dashboard.comingUp.empty", { days: data.windowDays })}</p>
            ) : (
              <ul data-slot="coming-up-list" className="flex flex-col">
                {data.rows.map((row) => {
                  const line = comingUpLine(row, t, i18n.resolvedLanguage);
                  return (
                    <li key={line.key} className="border-b last:border-b-0">
                      <Link
                        to={line.to}
                        {...(line.search === undefined ? {} : { search: line.search })}
                        className="flex min-h-11 items-center gap-3 py-2 hover:bg-muted/50"
                      >
                        <ComingUpIcon icon={line.icon} />
                        <span className="min-w-0 flex-1 text-sm">{line.title}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{line.detail}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {data.notCounted.includes("SERVICE_DUE_BY_KM") && (
              <p data-slot="coming-up-not-counted" className="pt-3 text-xs text-muted-foreground">
                {t("dashboard.comingUp.notCounted.SERVICE_DUE_BY_KM")}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Dashboard › Profit by vehicle: every vehicle, then the lines from all vehicles to company profit. */
export function DashboardVehiclesTab() {
  const { t } = useTranslation();
  const { query, overview, branchId, mode, range, board } = useDashboardMoney();
  const windows = useWindows(overview);
  const rows = overview === undefined ? [] : vehicleRows(overview, branchId);
  return (
    <div data-slot="dashboard-vehicles" data-mode={mode} className="flex flex-col gap-5">
      <RangeBar overview={overview} range={range} board={board} />
      {query.isError && <OverviewError onRetry={() => void query.refetch()} />}
      <Card>
        <CardHeader>
          <CardTitle>{t(`dashboard.vehicles.title.${mode}`)}</CardTitle>
          <CardDescription>
            {windows === undefined ? null : t(`dashboard.vehicles.description.${mode}`, { period: windows.periodShort })}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {overview === undefined ? (
            <Skeleton className="h-64 w-full" />
          ) : overview.vehicles === null ? (
            <p className="py-2 text-sm text-muted-foreground">{t("dashboard.vehicles.unavailable")}</p>
          ) : (
            <>
              <VehicleProfitTable overview={overview} rows={rows} mode={mode} />
              <CompanyLinesList overview={overview} rows={rows} mode={mode} branchChosen={branchId !== undefined} />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Dashboard › Profit by branch: each branch's vehicles, revenue, expenses and vehicle profit. */
export function DashboardBranchesTab() {
  const { t } = useTranslation();
  const { query, overview, branchId, mode, range, board } = useDashboardMoney();
  const windows = useWindows(overview);
  return (
    <div data-slot="dashboard-branches" data-mode={mode} className="flex flex-col gap-5">
      <RangeBar overview={overview} range={range} board={board} />
      {query.isError && <OverviewError onRetry={() => void query.refetch()} />}
      <Card>
        <CardHeader>
          <CardTitle>{t(`dashboard.branches.title.${mode}`)}</CardTitle>
          <CardDescription>
            {windows === undefined || overview === undefined
              ? null
              : t(`dashboard.branches.description.${mode}`, { period: windows.periodShort, currency: currencyUnit(overview.currency) })}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {overview === undefined ? (
            <Skeleton className="h-48 w-full" />
          ) : overview.branches === null ? (
            <p className="py-2 text-sm text-muted-foreground">{t("dashboard.vehicles.unavailable")}</p>
          ) : (
            <>
              <BranchProfitTable rows={branchRows(overview, branchId)} currency={overview.currency} mode={mode} />
              <CompanyCostsNote overview={overview} />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
