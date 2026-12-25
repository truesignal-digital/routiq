import { Link, useParams } from "@tanstack/react-router";
import { CalendarRange, ChevronRight, CircleCheck, Clock, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PeriodDetailResponse } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { StatusBlock, type StatusBlockProps } from "@/components/status-block.js";
import { Button } from "@/components/ui/button";
import { MoneyCard } from "@/finance/dashboard/money-page.js";
import { MONEY_ROWS, MoneyRow } from "@/finance/dashboard/MoneyRow.js";
import { monthsWindow, windowSearch } from "@/finance/entriesWindow.js";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { MonthsDenied, monthTitle, PeriodStatusBadge, usePeriodActions } from "@/finance/PeriodActions.js";
import { canManagePeriods, canReopenPeriod } from "@/finance/permissions.js";
import { usePeriod } from "@/finance/usePeriod.js";
import { HistoryLines } from "@/history/HistoryLines.js";
import { actorName } from "@/history/line.js";
import { formatDate, formatMoney, formatMonth, localizedLabel, profitOrLoss } from "@/lib/format.js";
import { isNotFound } from "@/lib/query-retry.js";
import { cn } from "@/lib/utils.js";
import { ALL_BRANCHES } from "@/shell/branch-context.js";
import { useRecordCrumb } from "@/shell/record-crumb.js";

/** Money › one accounting month (#890): its result, what blocks closing it, and who closed it. */
export function FinancePeriodScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const { periodCode } = useParams({ from: "/app/finance/periods/$periodCode" });
  // role-config: the roles that close a month.
  const canManage = canManagePeriods(me?.role, me?.enabledModules);
  const query = usePeriod(periodCode, canManage);
  if (me !== undefined && !canManage) return <MonthsDenied />;
  if (query.data !== undefined) return <Month month={query.data} />;
  if (query.isPending) return <LoadingState label={t("finance.periods.loading")} />;
  return isNotFound(query.error) ? (
    <EmptyState
      icon={<CalendarRange className="size-7" aria-hidden />}
      message={t("finance.periods.month.notFound")}
    />
  ) : (
    <ErrorState
      message={t("finance.periods.month.loadFailed")}
      retryLabel={t("finance.periods.retry")}
      onRetry={() => void query.refetch()}
    />
  );
}

function Month({ month }: { month: PeriodDetailResponse }) {
  const { t, i18n } = useTranslation();
  const title = monthTitle(month.periodCode, i18n.resolvedLanguage);
  useRecordCrumb(title);
  const { open, dialog } = usePeriodActions(() => month, month.currentPeriodCode);
  // The status already names who closed it; the history is for a month that was opened again.
  const history = month.events.length > (month.status === "LOCKED" ? 1 : 0);
  return (
    <div className="flex flex-col gap-4 pb-24 md:pb-0">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold">{title}</h2>
        <PeriodStatusBadge status={month.status} />
      </div>
      <MonthStatus month={month} onAsk={open} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          {month.status === "OPEN" && <LeftToDo month={month} />}
          <Result month={month} />
        </div>
        <div className="flex flex-col gap-4">
          {month.categories.length > 0 && <Categories month={month} />}
          <Entries month={month} />
          {history && (
            <MoneyCard slot="month-history" title={t("finance.periods.month.history")} ready>
              <HistoryLines
                headings="never"
                lines={month.events.map((event) => ({
                  eventId: event.id,
                  eventType: event.kind === "CLOSED" ? "posting_period.locked" : "posting_period.reopened",
                  occurredAt: event.occurredAt,
                  actor: event.actor,
                  note: event.reason,
                  noteCode: null,
                }))}
              />
            </MoneyCard>
          )}
        </div>
      </div>
      {dialog}
    </div>
  );
}

/** Where the month stands and the next step. */
function MonthStatus({
  month,
  onAsk,
}: {
  month: PeriodDetailResponse;
  onAsk: (month: string, action: "lock" | "reopen") => void;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const current = month.periodCode === month.currentPeriodCode;
  const blocked = month.waitingCount > 0 || month.receiptsMissingCount > 0;

  const closeButton = (variant: "default" | "outline") => (
    <Button type="button" variant={variant} onClick={() => onAsk(month.periodCode, "lock")}>
      <Lock aria-hidden />
      {label("lock-period")}
    </Button>
  );
  const status = (): StatusBlockProps => {
    if (month.status === "LOCKED") {
      const closing = month.events.find((event) => event.kind === "CLOSED");
      const date = formatDate(closing?.occurredAt ?? month.lockedAt, i18n.resolvedLanguage);
      return {
        tone: "neutral",
        icon: Lock,
        lead:
          closing === undefined
            ? t("finance.periods.statusLocked", { date })
            : t("finance.periods.month.closedBy", { name: actorName(closing.actor, t), date }),
        follow: t(current ? "finance.periods.month.closedCurrent" : "finance.periods.month.closedPast"),
        action: canReopenPeriod(me?.role, me?.enabledModules) ? (
          <Button type="button" variant="outline" onClick={() => onAsk(month.periodCode, "reopen")}>
            {label("reopen-period")}
          </Button>
        ) : undefined,
      };
    }
    // Closing the running month is rare, so it stays in the list's menu.
    if (current) {
      return {
        tone: "neutral",
        icon: CalendarRange,
        lead: t("finance.periods.month.running"),
        follow: t("finance.periods.month.closeWhenOver"),
      };
    }
    const follow = t("finance.periods.month.closing");
    return blocked
      ? { tone: "waiting", icon: Clock, lead: t("finance.periods.month.notReady"), follow, action: closeButton("outline") }
      : { tone: "success", icon: CircleCheck, lead: t("finance.periods.month.ready"), follow, action: closeButton("default") };
  };
  return <StatusBlock {...status()} />;
}

/** A line that opens the entries it counts. */
function EntriesLine({ search, children }: { search: Record<string, string | undefined>; children: ReactNode }) {
  return (
    <li>
      <Link
        to="/finance/entries"
        search={{ ...search, branch: "all" }}
        className="flex min-h-11 items-center justify-between gap-3 rounded-sm font-medium underline-offset-4 hover:underline"
      >
        <span>{children}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  );
}

/**
 * What still blocks closing; nothing when nothing does. Closing is for the
 * whole company, so what other branches have left is counted, without a link
 * or a detail: the reader cannot open it.
 */
function LeftToDo({ month }: { month: PeriodDetailResponse }) {
  const { t } = useTranslation();
  const { elsewhere } = month;
  const waiting = month.waitingCount - elsewhere.waitingCount;
  const receiptsMissing = month.receiptsMissingCount - elsewhere.receiptsMissingCount;
  if (month.waitingCount === 0 && month.receiptsMissingCount === 0) return null;
  const days = windowSearch(monthsWindow(month.periodCode));
  return (
    <MoneyCard slot="month-left" title={t("finance.periods.month.left")} ready>
      <ul className={MONEY_ROWS}>
        {waiting > 0 && (
          <EntriesLine search={{ ...days, status: "SUBMITTED" }}>
            {t("finance.periods.toApprove", { count: waiting })}
          </EntriesLine>
        )}
        {receiptsMissing > 0 && (
          <EntriesLine search={{ ...days, evidence: "MISSING" }}>
            {t("finance.periods.receiptsMissing", { count: receiptsMissing })}
          </EntriesLine>
        )}
        {elsewhere.waitingCount > 0 && (
          <li className="flex min-h-11 items-center text-muted-foreground">
            {t("finance.periods.month.toApproveElsewhere", { count: elsewhere.waitingCount })}
          </li>
        )}
        {elsewhere.receiptsMissingCount > 0 && (
          <li className="flex min-h-11 items-center text-muted-foreground">
            {t("finance.periods.month.receiptsMissingElsewhere", { count: elsewhere.receiptsMissingCount })}
          </li>
        )}
      </ul>
    </MoneyCard>
  );
}

/** What was posted in the month, in every branch, whatever the shell shows: a month is the whole company's. */
const figureOf = ({ periodCode }: PeriodDetailResponse) => ({
  ...monthsWindow(periodCode),
  periodCode,
  branchId: ALL_BRANCHES,
});

function Result({ month }: { month: PeriodDetailResponse }) {
  const { t } = useTranslation();
  const me = useMeContext();
  const ownBranches = me !== undefined && me.branchScope !== "ALL";
  const { currency } = month;
  const money = (minor: number) => formatMoney(minor, { currency });
  const result = profitOrLoss(month.profitMinor, { currency });
  return (
    <MoneyCard slot="month-result" title={t(ownBranches ? "finance.periods.month.resultOwn" : "finance.periods.month.result")} ready>
      {month.readableEntryCount === 0 ? (
        <p className="text-muted-foreground">
          {t(month.entryCount > 0 ? "finance.periods.month.nothingOwn" : "finance.periods.month.nothing")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="flex flex-col">
            <span className="text-sm text-muted-foreground">{result.label}</span>
            <span className={cn("text-3xl font-semibold tabular-nums", result.kind === "loss" && "text-destructive")}>
              {result.amount}
            </span>
          </p>
          <ul className={MONEY_ROWS}>
            <li>
              <TraceLink name={t("trace.revenue")} figure={{ of: "REVENUE", ...figureOf(month) }}>
                <MoneyRow name={t("trace.revenue")} amount={money(month.revenueMinor)} />
              </TraceLink>
            </li>
            <li>
              <TraceLink name={t("trace.expenses")} figure={{ of: "EXPENSE", ...figureOf(month) }}>
                <MoneyRow name={t("trace.expenses")} amount={money(month.expenseMinor)} />
              </TraceLink>
            </li>
          </ul>
          {month.otherCurrencyEntries > 0 && (
            <p className="text-muted-foreground">{t("trace.otherCurrency", { count: month.otherCurrencyEntries })}</p>
          )}
        </div>
      )}
    </MoneyCard>
  );
}

function Categories({ month }: { month: PeriodDetailResponse }) {
  const { t, i18n } = useTranslation();
  return (
    <MoneyCard slot="month-categories" title={t("dashboard.spending.title")} ready>
      <ul className={MONEY_ROWS}>
        {month.categories.map((row) => {
          const name = localizedLabel(row, i18n.resolvedLanguage);
          return (
            <li key={row.code}>
              <TraceLink name={name} figure={{ of: "EXPENSE", ...figureOf(month), category: row.code }}>
                <MoneyRow name={name} amount={formatMoney(row.expenseMinor, { currency: month.currency })} />
              </TraceLink>
              {row.cancels.map((cancel) => (
                <CancelsLink key={cancel.datedMonth} month={month} code={row.code} {...cancel} />
              ))}
            </li>
          );
        })}
      </ul>
    </MoneyCard>
  );
}

/** Why a category is below zero, and the cancelling entries that made it so. */
function CancelsLink({
  month,
  code,
  datedMonth,
  entryId,
}: { month: PeriodDetailResponse; code: string } & PeriodDetailResponse["categories"][number]["cancels"][number]) {
  const { t } = useTranslation();
  const otherMonth = useOtherMonth(month);
  const className =
    "inline-flex min-h-11 items-start text-xs text-muted-foreground underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground";
  const words = t("finance.periods.month.cancels", { several: String(entryId === null), ...otherMonth(datedMonth) });
  return entryId === null ? (
    <Link
      to="/finance/entries"
      search={{ ...windowSearch(monthsWindow(datedMonth)), periodCode: month.periodCode, category: code, branch: "all" }}
      className={className}
    >
      {words}
    </Link>
  ) : (
    <Link to="/finance/entries/$entryId" params={{ entryId }} className={className}>
      {words}
    </Link>
  );
}

/** Another month as a sentence names it: with its year only when that differs, and French "d'octobre". */
function useOtherMonth({ periodCode }: PeriodDetailResponse) {
  const { i18n } = useTranslation();
  return (other: string) => {
    const month = formatMonth(other, i18n.resolvedLanguage, { year: other.slice(0, 4) !== periodCode.slice(0, 4) });
    return { month, vowel: String(/^[aeiou]/i.test(month)) };
  };
}

/**
 * The month's entries, and the late ones: their own month was closed when they
 * came, so here and in Money, by date, they fall in different months.
 */
function Entries({ month }: { month: PeriodDetailResponse }) {
  const { t } = useTranslation();
  const otherMonth = useOtherMonth(month);
  if (month.readableEntryCount === 0 && month.late.length === 0) return null;
  return (
    <MoneyCard slot="month-entries" title={t("finance.periods.month.entries")} ready>
      <ul className={MONEY_ROWS}>
        {month.readableEntryCount > 0 && (
          <EntriesLine search={{ periodCode: month.periodCode, status: "LEDGER" }}>
            {t("finance.periods.month.open", { count: month.readableEntryCount })}
          </EntriesLine>
        )}
        {month.late.map(({ datedMonth, postedMonth, entryCount }) => {
          const here = postedMonth === month.periodCode;
          return (
            <EntriesLine
              key={`${datedMonth}:${postedMonth}`}
              search={{ ...windowSearch(monthsWindow(datedMonth)), periodCode: postedMonth }}
            >
              {t(here ? "finance.periods.month.countedHere" : "finance.periods.month.countedElsewhere", {
                count: entryCount,
                ...otherMonth(here ? datedMonth : postedMonth),
              })}
            </EntriesLine>
          );
        })}
      </ul>
    </MoneyCard>
  );
}
