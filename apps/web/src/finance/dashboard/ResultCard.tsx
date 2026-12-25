import { Link } from "@tanstack/react-router";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { windowSearch } from "@/finance/entriesWindow.js";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatMoney, profitOrLoss, startOfSentence } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { useWindowLabels } from "@/overview/RangeBar.js";
import { MoneyCard, type MoneyPage } from "./money-page.js";
import type { DashboardMode } from "./money-view.js";

/** Only these say the two windows can be compared; the others mean the books do not reach back that far. */
const COMPARABLE: ReadonlySet<string> = new Set(["AHEAD", "BEHIND", "FLAT"]);

const LINE_LINK = "inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground sm:min-h-0";

/**
 * Did we make money? One figure, the two that make it, one comparison when
 * there is something to compare with, how to see where it comes from, and
 * what it leaves out. A company that records no revenue reads its expenses.
 */
export function ResultCard({
  page: { overview, mode, lastMonth },
  withTodo = false,
}: {
  page: Pick<MoneyPage, "overview" | "mode" | "lastMonth">;
  /** To do is on the same page and says what waits, over every month: a second amount here would never match it. */
  withTodo?: boolean | undefined;
}) {
  const { t, i18n } = useTranslation();
  const windows = useWindowLabels(overview);
  return (
    <MoneyCard
      slot="money-result"
      title={windows === undefined ? t("dashboard.result.title") : startOfSentence(windows.period, i18n.resolvedLanguage)}
      ready={overview !== undefined}
    >
      {overview !== undefined && (
        <div className="flex flex-col gap-2">
          {overview.counted.postedEntries === 0 ? (
            <NothingCounted overview={overview} mode={mode} lastMonth={lastMonth} />
          ) : (
            <Result overview={overview} mode={mode} comparison={windows?.comparisonShort ?? ""} />
          )}
          <LeftOut overview={overview} withTodo={withTodo} />
        </div>
      )}
    </MoneyCard>
  );
}

function resultOf(minor: number, mode: DashboardMode, currency: string) {
  return mode === "profit" ? profitOrLoss(minor, { currency }) : undefined;
}

/** A month with nothing counted yet: said in one line, with last month's result to open. */
function NothingCounted({
  overview,
  mode,
  lastMonth,
}: {
  overview: FinanceOverviewResponse;
  mode: DashboardMode;
  lastMonth: MoneyPage["lastMonth"];
}) {
  const { t } = useTranslation();
  const { currency, range } = overview;
  const last = overview.series.at(-1);
  return (
    <>
      <p className="text-base">{t("dashboard.result.noEntries")}</p>
      {range === "THIS_MONTH" && last !== undefined && (last.revenueMinor !== 0 || last.expenseMinor !== 0) && (
        <Link {...lastMonth} data-slot="money-last-month" className={cn(LINE_LINK, "self-start tabular-nums")}>
          {t("dashboard.result.lastMonth", {
            result:
              resultOf(last.profitMinor ?? 0, mode, currency)?.text ??
              `${t("trace.expenses")} ${formatMoney(last.expenseMinor, { currency })}`,
          })}
        </Link>
      )}
    </>
  );
}

function Result({
  overview,
  mode,
  comparison,
}: {
  overview: FinanceOverviewResponse;
  mode: DashboardMode;
  comparison: string;
}) {
  const { t } = useTranslation();
  const { currency, period, summary, companyProfit } = overview;
  const money = (minor: number) => formatMoney(minor, { currency });
  const result = resultOf(period.profitMinor ?? 0, mode, currency);
  const before =
    COMPARABLE.has(summary.template) && overview.counted.comparisonPostedEntries > 0
      ? (resultOf(overview.comparison.profitMinor ?? 0, mode, currency)?.text ?? money(overview.comparison.expenseMinor))
      : undefined;
  const parts =
    mode === "profit"
      ? t("dashboard.result.profitParts", { revenue: money(period.revenueMinor), expenses: money(period.expenseMinor) })
      : companyProfit !== null
        ? t("dashboard.result.costParts", {
            vehicles: money(period.expenseMinor - companyProfit.period.ordinaryCompanyCostsMinor),
            company: money(companyProfit.period.ordinaryCompanyCostsMinor),
          })
        : t("dashboard.result.revenue", { revenue: money(period.revenueMinor) });
  return (
    <>
      <p className="flex flex-col">
        <span className="text-sm text-muted-foreground">{result?.label ?? t("trace.expenses")}</span>
        <span
          data-slot="money-result-amount"
          className={cn("text-3xl font-semibold tabular-nums", result?.kind === "loss" && "text-destructive")}
        >
          {result?.amount ?? money(period.expenseMinor)}
        </span>
      </p>
      <p className="tabular-nums">{parts}</p>
      {before !== undefined && (
        <p className="text-muted-foreground tabular-nums">
          {t("dashboard.result.before", { period: comparison, result: before })}
        </p>
      )}
      <TraceLink
        className="self-start"
        figure={{ of: mode === "profit" ? "PROFIT" : "EXPENSE", from: period.from, to: period.to }}
      />
    </>
  );
}

/**
 * What the figure leaves out; the amount opens the entries it sums. Missing
 * receipts are not here: those entries are counted, and To do lists them.
 */
function LeftOut({ overview, withTodo }: { overview: FinanceOverviewResponse; withTodo: boolean }) {
  const { t } = useTranslation();
  const { period, currency, notCounted } = overview;
  const window = windowSearch(period);
  const { revenueMinor, expenseMinor } = notCounted.waitingApproval;
  const waiting = revenueMinor === 0 ? "waitingExpenses" : expenseMinor === 0 ? "waitingRevenue" : "waitingBoth";
  const counted = overview.counted.postedEntries > 0;
  const showWaiting = !withTodo && notCounted.waitingApproval.count > 0;
  if (!counted && !showWaiting && notCounted.otherCurrencyEntries === 0) return null;
  return (
    <ul data-slot="money-left-out" className="flex flex-col gap-1 border-t pt-3 text-muted-foreground">
      {showWaiting && (
        <li>
          <Link to="/finance/entries" search={{ status: "SUBMITTED", ...window }} className={LINE_LINK}>
            {t(`dashboard.result.${waiting}`, {
              revenue: formatMoney(revenueMinor, { currency }),
              expenses: formatMoney(expenseMinor, { currency }),
            })}
          </Link>
        </li>
      )}
      {counted && (notCounted.openTrips ?? 0) > 0 && <li>{t("dashboard.result.openTrips", { count: notCounted.openTrips ?? 0 })}</li>}
      {notCounted.otherCurrencyEntries > 0 && (
        <li>{t("dashboard.result.otherCurrency", { count: notCounted.otherCurrencyEntries })}</li>
      )}
      {counted && <li>{t("trace.taxesAndLoans")}</li>}
    </ul>
  );
}
