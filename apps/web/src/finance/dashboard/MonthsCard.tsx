import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { monthsWindow } from "@/finance/entriesWindow.js";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatCompact, formatDateRange, formatMoney, formatMonth, profitOrLoss, startOfSentence } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { MoneyCard, type MoneyPage } from "./money-page.js";
import type { DashboardMode } from "./money-view.js";

/** The closed months, side by side; a month opens the sum behind it. */
export function MonthsCard({ page: { overview, mode } }: { page: Pick<MoneyPage, "overview" | "mode"> }) {
  const { t, i18n } = useTranslation();
  // Months before the first entry say nothing: the chart starts where the books do.
  const series = overview?.series ?? [];
  const first = series.findIndex((month) => month.revenueMinor !== 0 || month.expenseMinor !== 0);
  const months = first === -1 ? [] : series.slice(first);
  const from = months[0];
  const to = months.at(-1);
  // The months drawn, not the twelve asked for: a new company has fewer.
  const drawn =
    from === undefined || to === undefined
      ? undefined
      : startOfSentence(
          formatDateRange(`${from.periodCode}-01`, `${to.periodCode}-01`, i18n.resolvedLanguage, { unit: "months" }),
          i18n.resolvedLanguage,
        );
  return (
    <MoneyCard
      slot="money-months"
      title={t("dashboard.cards.months.title")}
      detail={overview === undefined ? "" : drawn}
      ready={overview !== undefined}
    >
      {months.length === 0 ? (
        <p className="text-muted-foreground">{t("dashboard.months.empty")}</p>
      ) : (
        <Columns months={months} mode={mode} currency={overview?.currency ?? "XAF"} />
      )}
    </MoneyCard>
  );
}

/** Twelve months do not fit a phone: it opens on the latest ones. */
const showLatest = (list: HTMLOListElement | null) => {
  if (list !== null) list.scrollLeft = list.scrollWidth;
};

function Columns({
  months,
  mode,
  currency,
}: {
  months: FinanceOverviewResponse["series"];
  mode: DashboardMode;
  currency: string;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const top = Math.max(1, ...months.flatMap((month) => [mode === "profit" ? month.revenueMinor : 0, month.expenseMinor]));
  const height = (minor: number) => ({ height: `${(Math.max(minor, 0) / top) * 100}%` });
  return (
    <>
      {mode === "profit" && (
        <p className="mb-3 flex gap-4 text-xs text-muted-foreground" aria-hidden>
          <Key colour="bg-chart-2">{t("trace.revenue")}</Key>
          <Key colour="bg-chart-1">{t("trace.expenses")}</Key>
        </p>
      )}
      <ol ref={showLatest} className="relative flex gap-1 overflow-x-auto">
        {months.map((month) => {
          const minor = mode === "profit" ? (month.profitMinor ?? 0) : month.expenseMinor;
          const loss = mode === "profit" && minor < 0;
          const result = mode === "profit" ? profitOrLoss(minor, { currency }).text : formatMoney(minor, { currency });
          const name = formatMonth(month.periodCode, language);
          return (
            <li key={month.periodCode} className="min-w-11 flex-1 sm:min-w-8">
              <TraceLink
                name={startOfSentence(name, language)}
                month
                className="group/month rounded-md hover:bg-muted/50"
                figure={{ of: mode === "profit" ? "PROFIT" : "EXPENSE", ...monthsWindow(month.periodCode) }}
              >
                <span className="sr-only">{`${name}: ${result}`}</span>
                <span aria-hidden className="flex flex-col items-center gap-1 text-xs">
                  <span className="flex h-36 w-full items-end justify-center gap-0.5 border-b">
                    {mode === "profit" && (
                      <span className="w-1/3 max-w-10 rounded-t-[3px] bg-chart-2" style={height(month.revenueMinor)} />
                    )}
                    <span
                      className={cn("w-1/3 max-w-10 rounded-t-[3px]", mode === "profit" ? "bg-chart-1" : "bg-chart-2")}
                      style={height(month.expenseMinor)}
                    />
                  </span>
                  <span className="underline decoration-foreground/40 underline-offset-4 group-hover/month:decoration-foreground">
                    {formatMonth(month.periodCode, language, { month: "short", year: false })}
                  </span>
                  <span className={cn("text-center font-medium whitespace-nowrap tabular-nums", loss && "text-destructive")}>
                    {loss && <span className="block">{t("common.loss")}</span>}
                    {formatCompact(loss ? -minor : minor, language)}
                  </span>
                </span>
              </TraceLink>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Key({ colour, children }: { colour: string; children: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("size-2.5 rounded-[2px]", colour)} />
      {children}
    </span>
  );
}
