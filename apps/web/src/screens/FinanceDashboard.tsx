import type { ReactNode } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import { COMING_UP_READER_ROLES, TODO_MONEY_CODES, TODO_PAYMENT_CODES, type DashboardCard, type Role } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { ActionList } from "@/action/ActionList.js";
import { useMeContext } from "@/auth/me.js";
import { PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { ModulePage } from "@/components/module-page.js";
import { Skeleton } from "@/components/ui/skeleton";
import { showsDashboardOverview, showsOwnProblems, showsOwnTrips } from "@/dashboard/cards.js";
import { CardRoom } from "@/dashboard/card-room.js";
import { LateNotices } from "@/dashboard/late-notices.js";
import { useMyDashboard } from "@/dashboard/MyDashboard.js";
import { useMyDashboards } from "@/dashboard/useMyDashboards.js";
import { ROW_CLASS, storedRows, type DashboardWidget } from "@/dashboard/widgets.js";
import { BranchProfitTable, branchRows } from "@/finance/dashboard/BranchProfit.js";
import { BranchesCard } from "@/finance/dashboard/BranchesCard.js";
import { Columns } from "@/finance/dashboard/Columns.js";
import { ComingUpCard } from "@/finance/dashboard/ComingUpCard.js";
import { EntriesCard, LatestExpenses, MyEntries, MY_MISSING_RECEIPTS, useMyRefused } from "@/finance/dashboard/EntriesCard.js";
import { FleetCard } from "@/finance/dashboard/FleetCard.js";
import { MoneyCard, useMoneyPage, type MoneyPage } from "@/finance/dashboard/money-page.js";
import { vehicleRows } from "@/finance/dashboard/money-view.js";
import { MonthsCard } from "@/finance/dashboard/MonthsCard.js";
import { useMyProblems } from "@/finance/dashboard/MyProblems.js";
import { PeriodChoice } from "@/finance/dashboard/PeriodChoice.js";
import { ResultCard } from "@/finance/dashboard/ResultCard.js";
import { ToDoCard } from "@/finance/dashboard/ToDoCard.js";
import { MyTripsCard } from "@/finance/dashboard/TripsCard.js";
import { TrucksCard } from "@/finance/dashboard/TrucksCard.js";
import { CompanyLinesList, VehicleProfitTable } from "@/finance/dashboard/VehicleProfit.js";
import { WhereMoneyWent } from "@/finance/dashboard/WhereMoneyWent.js";
import { WhyCard } from "@/finance/dashboard/WhyCard.js";
import { formatMoney, startOfSentence } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { useWindowLabels } from "@/overview/RangeBar.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";

/** The first page of everyone who reads money: the company's, or their own work. */
export function DashboardHome() {
  const me = useMeContext();
  // role-config: who reads the company's money is `showsDashboardOverview`.
  return showsDashboardOverview(me?.role, me?.enabledModules) ? <CompanyHome role={me?.role} /> : <MyWork />;
}

function CompanyHome({ role }: { role: Role | undefined }) {
  const { t } = useTranslation();
  const page = useMoneyPage();
  const search: { dashboard?: string | undefined } = useSearch({ strict: false });
  const saved = useMyDashboards().data?.dashboards ?? [];
  const savedBoard = saved.find((dashboard) => dashboard.id === search.dashboard);
  const { placed, action, board, pending, notice } = useMyDashboard(page);
  // role-config: a director decides at any amount, so nobody refuses their entries.
  const refused = useMyRefused(role !== "DIRECTOR");
  return (
    <PageContainer>
      <PageHeader title={savedBoard?.name ?? t("home.title")} actions={savedBoard === undefined ? action : undefined} />
      <div data-slot="dashboard-home" data-shift-region="board" data-mode={page.mode} className="mt-4 flex flex-col gap-5">
        <PeriodChoice range={page.range} onChange={page.choose} />
        {savedBoard !== undefined && page.failed}
        {refused.card}
        {savedBoard !== undefined
          ? storedRows(savedBoard.rows).map((row) => (
              <div
                key={row.widgets.map(({ widget }) => widget).join("+")}
                className={cn("grid grid-cols-1 items-start gap-5", ROW_CLASS[row.layout])}
              >
                {row.widgets.map(({ widget }) => (
                  <CardRoom key={widget} card={`saved-${widget}`} range={page.range}>
                    <SavedBlock widget={widget} page={page} />
                  </CardRoom>
                ))}
              </div>
            ))
          : board((card) => <BoardCard card={card} page={page} placed={placed} />)}
        {saved.length > 0 && !pending && (
          <Link
            to="/dashboards"
            className="inline-flex min-h-11 items-center self-start text-sm text-muted-foreground underline underline-offset-4"
          >
            {t("dashboard.saved.title")}
          </Link>
        )}
        <LateNotices>
          {savedBoard === undefined && notice}
          {refused.notice}
        </LateNotices>
      </div>
    </PageContainer>
  );
}

function BoardCard({
  card,
  page,
  placed,
}: {
  card: DashboardCard;
  page: MoneyPage;
  /** Every card of the page: a fact another card already says is not said twice. */
  placed: readonly DashboardCard[];
}) {
  switch (card) {
    case "result":
      return <ResultCard page={page} />;
    case "todo":
      return <ToDoCard />;
    case "spending":
      return <WhereMoneyWent page={page} />;
    case "trucks":
      return <TrucksCard page={page} withFleet={placed.includes("fleet")} />;
    case "months":
      return <MonthsCard page={page} />;
    case "latest":
      return <LatestExpenses page={page} />;
    case "why":
      return <WhyCard page={page} />;
    case "branches":
      return <BranchesCard page={page} />;
    case "comingUp":
      return <ComingUpCard />;
    case "fleet":
      return <FleetCard page={page} />;
  }
}

/** A saved dashboard's widget, drawn by the block that answers the same question. */
function SavedBlock({ widget, page }: { widget: DashboardWidget; page: MoneyPage }) {
  if (widget === "todo") return <ToDoCard />;
  if (widget === "comingUp") return <ComingUpCard />;
  if (page.failed) return null;
  switch (widget) {
    case "summary":
      return <ResultCard page={page} />;
    case "why":
      return <WhyCard page={page} />;
    case "vehicles":
      return <TrucksCard page={page} />;
    case "months":
      return <MonthsCard page={page} />;
    case "branches":
      return <BranchesCard page={page} />;
  }
}

/**
 * The first page of a cashier or a driver: the money people wait for at the
 * cash desk, what they can start, then what became of the problems they
 * reported, their own trips, their missing receipts and their other entries with where each stands.
 */
function MyWork() {
  const { t } = useTranslation();
  const me = useMeContext();
  const showTrips = showsOwnTrips(me?.role, me?.enabledModules);
  const refused = useMyRefused();
  const problems = useMyProblems(showsOwnProblems(me?.role, me?.enabledModules));
  return (
    <PageContainer>
      <PageHeader title={t("home.title")} />
      <div data-slot="my-work" data-shift-region="board" className="mt-4 flex flex-col gap-5">
        {/* role-config: the cash desk gives money and takes it back, so somebody is waiting for it. */}
        {me?.role === "CASHIER" && (
          <CardRoom card="my-payments">
            <ToDoCard only={TODO_PAYMENT_CODES} />
          </CardRoom>
        )}
        <ActionList />
        {refused.card}
        {problems.card}
        {showTrips && (
          <CardRoom card="my-trips">
            <MyTripsCard />
          </CardRoom>
        )}
        <CardRoom card="my-missing-receipts">
          <EntriesCard
            slot="my-missing-receipts"
            title={t("dashboard.mine.missingReceipts")}
            empty={t("dashboard.mine.noMissingReceipts")}
            params={MY_MISSING_RECEIPTS}
          />
        </CardRoom>
        <CardRoom card="my-entries">
          <MyEntries />
        </CardRoom>
        {problems.late}
        <LateNotices>{refused.notice}</LateNotices>
      </div>
    </PageContainer>
  );
}

/** Everything that waits, then what falls due next. */
export function DashboardTodoPage() {
  const { t } = useTranslation();
  const role = useMeContext()?.role;
  return (
    <PageContainer>
      <PageHeader title={t("dashboard.todo.title")} />
      <div className="mt-4 flex flex-col gap-5">
        <ToDoCard whole />
        {/* role-config: the server answers what falls due to these roles only. */}
        {role !== undefined && (COMING_UP_READER_ROLES as readonly Role[]).includes(role) && <ComingUpCard />}
      </div>
    </PageContainer>
  );
}

export function ProfitByVehiclePage() {
  const { t } = useTranslation();
  const page = useMoneyPage();
  const branchId = useAmbientBranchId();
  const { overview, mode } = page;
  return (
    <ProfitPage page={page} active="vehicles">
      {overview === undefined ? null : overview.vehicles === null ? (
        <p>{t("dashboard.vehicles.unavailable")}</p>
      ) : (
        <>
          <VehicleProfitTable overview={overview} rows={vehicleRows(overview, branchId)} mode={mode} />
          <CompanyLinesList
            overview={overview}
            rows={vehicleRows(overview, branchId)}
            mode={mode}
            branchChosen={branchId !== undefined}
          />
        </>
      )}
    </ProfitPage>
  );
}

export function ProfitByBranchPage() {
  const { t } = useTranslation();
  const page = useMoneyPage();
  const branchId = useAmbientBranchId();
  const { overview, mode } = page;
  return (
    <ProfitPage page={page} active="branches">
      {overview === undefined ? null : overview.branches === null ? (
        <p>{t("dashboard.vehicles.unavailable")}</p>
      ) : (
        <>
          <BranchProfitTable overview={overview} rows={branchRows(overview, branchId)} mode={mode} />
          {overview.companyProfit !== null && overview.companyProfit.period.ordinaryCompanyCostsMinor !== 0 && (
            <p data-slot="company-costs-note" className="text-sm text-muted-foreground">
              {t("dashboard.branches.companyCostsNote", {
                amount: formatMoney(overview.companyProfit.period.ordinaryCompanyCostsMinor, {
                  currency: overview.currency,
                }),
              })}
            </p>
          )}
        </>
      )}
    </ProfitPage>
  );
}

/** Profit by vehicle and by branch: one page, the second tab only where there is more than one branch. */
function ProfitPage({
  page,
  active,
  children,
}: {
  page: MoneyPage;
  active: "vehicles" | "branches";
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const windows = useWindowLabels(page.overview);
  const search = { range: page.range };
  const byBranch = active === "branches" || (page.overview?.branches?.length ?? 0) > 1;
  const title = t(`dashboard.profitPage.${page.mode}`);
  return (
    <ModulePage
      title={title}
      tabsLabel={title}
      active={active}
      tabs={[
        { key: "vehicles", label: t("dashboard.profitPage.byVehicle"), to: "/profit-by-vehicle", search },
        ...(byBranch
          ? [{ key: "branches" as const, label: t("dashboard.profitPage.byBranch"), to: "/profit-by-branch", search }]
          : []),
      ]}
    >
      <div data-slot={`dashboard-${active}`} data-mode={page.mode} className="flex flex-col gap-4">
        <PeriodChoice range={page.range} onChange={page.choose} underTabs={byBranch} />
        {page.failed ??
          (page.overview === undefined || windows === undefined ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <>
              <p data-slot="profit-period" className="text-sm text-muted-foreground">
                {startOfSentence(windows.period, i18n.resolvedLanguage)}
              </p>
              {children}
            </>
          ))}
      </div>
    </ModulePage>
  );
}

/** Money › Overview: the result, the last expenses, where the money went, and what waits about money. */
export function MoneyOverviewBlocks() {
  const page = useMoneyPage();
  const role = useMeContext()?.role;
  // role-config: a director and an administrator have the whole To do on their
  // first page. Money is Finance's own page, and a cashier's first page has only the payments.
  const showTodo = role === "FINANCE" || role === "CASHIER";
  const months = !page.failed && (
    <CardRoom card="money-months" range={page.range}>
      <MonthsCard page={page} />
    </CardRoom>
  );
  return (
    <div data-slot="money-overview" data-mode={page.mode} className="flex flex-col gap-5">
      <PeriodChoice range={page.range} onChange={page.choose} underTabs />
      {page.failed}
      <Columns>
        {!page.failed && (
          <CardRoom card="money-result" range={page.range}>
            <ResultCard page={page} />
          </CardRoom>
        )}
        {!page.failed && (
          <CardRoom card="money-latest" range={page.range}>
            <LatestExpenses page={page} />
          </CardRoom>
        )}
        {!page.failed && (
          <CardRoom card="money-spending" range={page.range}>
            <WhereMoneyWent page={page} />
          </CardRoom>
        )}
        {showTodo && (
          <CardRoom card="money-todo">
            <ToDoCard only={TODO_MONEY_CODES} />
          </CardRoom>
        )}
        {/* Without To do the right column is one block short: the months take its place. */}
        {!showTodo && months}
      </Columns>
      {showTodo && months}
    </div>
  );
}
