import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CompareBars } from "@/components/overview/compare-bars.js";
import { formatMoney, formatMonth, localizedLabel, startOfSentence } from "@/lib/format.js";
import { NotCountedYet } from "@/finance/NotCountedYet.js";
import type { WindowLabels } from "@/overview/RangeBar.js";
import { profitBridge } from "./bridge.js";
import type { DashboardMode } from "./money-view.js";
import { ProfitBridge } from "./ProfitBridge.js";
import { resultStory, stockMoveRows, type ResultReason, type ResultStory as Story, type StockMoveKey } from "./result-story.js";

/**
 * "What changed the profit" in words first (dashboards.html, ResultStory): the
 * result, how it compares, and the few biggest reasons, each opening the
 * entries it adds up. The step-by-step calculation stays one tap away. Store
 * moves that changed no result have their own list, so nobody reads them as a
 * gain or a loss.
 */
export function ResultStory({
  overview,
  mode,
  windows,
}: {
  overview: FinanceOverviewResponse;
  mode: DashboardMode;
  windows: WindowLabels;
}) {
  const { t } = useTranslation();
  const story = resultStory(overview, mode);
  const row = (reason: ResultReason) => (
    <ReasonRow key={reason.key} reason={reason} story={story} mode={mode} windows={windows} currency={overview.currency} />
  );
  return (
    <div data-slot="result-story" data-posted={story.posted} className="flex flex-col gap-4">
      <ResultSentences story={story} mode={mode} windows={windows} currency={overview.currency} />
      {/* With nothing posted, what still waits for approval is the reason there is no result. */}
      {(story.posted === "comparison" || story.posted === "neither") && overview.notCounted.waitingApproval.count > 0 && (
        <p data-slot="result-waiting" className="text-sm">
          <NotCountedYet overview={overview} />
        </p>
      )}
      {story.reasons.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">
            {t(story.posted === "both" ? "dashboard.why.reasons" : `dashboard.why.madeOf.${mode}`)}
          </h3>
          <ul data-slot="result-reasons" className="flex flex-col">
            {story.reasons.map(row)}
          </ul>
          {/* The full calculation lists the smaller changes; without a comparison there is none, so they open here. */}
          {story.smaller.length > 0 &&
            (story.posted === "both" ? (
              <p data-slot="result-smaller" className="text-xs text-muted-foreground">
                {t("dashboard.why.smaller", { count: story.smaller.length })}
              </p>
            ) : (
              <OnDemand slot="result-smaller" label={t("dashboard.why.smallerAmounts", { count: story.smaller.length })}>
                <ul className="flex flex-col">{story.smaller.map(row)}</ul>
              </OnDemand>
            ))}
        </section>
      )}
      <StockMoves overview={overview} mode={mode} />
      {story.posted === "both" && <Calculation overview={overview} mode={mode} windows={windows} />}
    </div>
  );
}

function ResultSentences({
  story,
  mode,
  windows,
  currency,
}: {
  story: Story;
  mode: DashboardMode;
  windows: WindowLabels;
  currency: string;
}) {
  const { t, i18n } = useTranslation();
  const { period, comparison } = windows;
  const kind = (minor: number) => (minor < 0 ? "loss" : minor > 0 ? "profit" : "even");
  const amount = (minor: number) => formatMoney(Math.abs(minor), { currency });
  const compared = story.periodMinor - story.comparisonMinor;
  const direction = compared > 0 ? "up" : compared < 0 ? "down" : "same";

  let headline: string;
  let detail: string | undefined;
  if (story.posted === "comparison" || story.posted === "neither") {
    headline = t(`dashboard.why.nothing.${mode}`, { period });
    detail =
      story.posted === "neither"
        ? t("dashboard.why.nothingBefore", { comparison })
        : t(`dashboard.why.before.${mode}`, {
            comparison,
            kind: kind(story.comparisonMinor),
            amount: amount(story.comparisonMinor),
          });
  } else {
    headline = t(`dashboard.why.result.${mode}`, { period, kind: kind(story.periodMinor), amount: amount(story.periodMinor) });
    detail =
      story.posted === "period"
        ? t("dashboard.why.nothingBefore", { comparison })
        : t(`dashboard.why.compared.${mode}`, {
            comparison,
            direction,
            difference: amount(compared),
            kind: kind(story.comparisonMinor),
            amount: amount(story.comparisonMinor),
          });
  }
  return (
    <div className="flex flex-col gap-1">
      <p data-slot="result-sentence" className="font-heading text-base leading-snug font-semibold sm:text-lg">
        {startOfSentence(headline, i18n.resolvedLanguage)}
      </p>
      <p data-slot="result-comparison" className="text-sm text-muted-foreground">
        {detail}
      </p>
    </div>
  );
}

function ReasonRow({
  reason,
  story,
  mode,
  windows,
  currency,
}: {
  reason: ResultReason;
  story: Story;
  mode: DashboardMode;
  windows: WindowLabels;
  currency: string;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const money = (minor: number) => formatMoney(minor, { currency });
  const direction = reason.changeMinor > 0 ? "up" : "down";
  const change = money(Math.abs(reason.changeMinor));
  const title =
    story.posted !== "both"
      ? reason.category === null
        ? t("dashboard.bridge.revenue")
        : localizedLabel(reason.category, language)
      : reason.category === null
        ? t("overview.summary.money.reasonRevenue", { direction, amount: change })
        : t("overview.summary.money.reasonCategory", {
            direction,
            amount: change,
            category: localizedLabel(reason.category, language),
          });
  const kind = reason.category === null ? "revenue" : "expenses";
  return (
    <li data-slot="result-reason" data-reason={reason.key} className="border-b last:border-b-0">
      <StoryLink
        to="/finance/entries"
        search={{
          status: "LEDGER",
          direction: reason.category === null ? "REVENUE" : "EXPENSE",
          category: reason.category?.code,
          economicMonth: story.month,
        }}
        value={formatMoney(reason.effectMinor, { currency, ...(mode === "profit" || story.posted === "both" ? { sign: { context: "net" } } : {}) })}
      >
        <span className="text-sm font-medium">{title}</span>
        {story.posted === "both" && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("dashboard.why.amounts", {
              period: windows.periodShort,
              amount: money(reason.periodMinor),
              comparison: windows.comparisonShort,
              before: money(reason.comparisonMinor),
            })}
          </span>
        )}
        <span className="text-xs text-muted-foreground underline underline-offset-4">
          {story.month === undefined
            ? t(`dashboard.why.openAll.${kind}`)
            : t(`dashboard.why.openMonth.${kind}`, { month: formatMonth(story.month, language) })}
        </span>
      </StoryLink>
    </li>
  );
}

/** One row that opens the records behind it: the words left, the amount right. */
function StoryLink({
  to,
  search,
  value,
  children,
}: {
  to: string;
  search: Record<string, string | undefined>;
  value: string;
  children: ReactNode;
}) {
  return (
    <Link to={to} search={search} className="flex min-h-11 items-center justify-between gap-3 py-2 hover:bg-muted/50">
      <span className="flex min-w-0 flex-col gap-0.5">{children}</span>
      <span className="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums">
        {value}
        <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
      </span>
    </Link>
  );
}

/** Where the store's records of each move are; every reader of this card reads the Stock page. */
const STOCK_MOVE_KIND: Record<StockMoveKey, Record<"in" | "out", string>> = {
  partsOnVehicles: { out: "ISSUE", in: "RETURN" },
  countDifferences: { out: "ADJUSTMENT", in: "ADJUSTMENT" },
  receivedNotInvoiced: { out: "RECEIPT", in: "RECEIPT" },
};

function StockMoves({ overview, mode }: { overview: FinanceOverviewResponse; mode: DashboardMode }) {
  const { t } = useTranslation();
  const rows = stockMoveRows(overview);
  if (rows.length === 0) return null;
  return (
    <section data-slot="result-stock-moves" className="flex flex-col gap-1 rounded-lg bg-muted/50 px-3 py-2">
      <h3 className="text-sm font-semibold">{t(`dashboard.why.stock.title.${mode}`)}</h3>
      <ul className="flex flex-col">
        {rows.map(({ key, minor }) => {
          const direction = minor > 0 ? "out" : "in";
          return (
            <li key={key} data-slot="result-stock-move" data-move={key} className="border-b last:border-b-0">
              <StoryLink
                to="/stock/movements"
                search={{ kind: STOCK_MOVE_KIND[key][direction] }}
                value={formatMoney(Math.abs(minor), { currency: overview.currency })}
              >
                <span className="text-sm font-medium">{t(`dashboard.why.stock.${key}.label`, { direction })}</span>
                <span className="text-xs text-muted-foreground">{t(`dashboard.why.stock.${key}.detail`, { direction })}</span>
                <span className="text-xs text-muted-foreground underline underline-offset-4">
                  {t(`dashboard.why.stock.${key}.open`, { direction })}
                </span>
              </StoryLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** From the comparison's result to this one, every step. */
function Calculation({ overview, mode, windows }: { overview: FinanceOverviewResponse; mode: DashboardMode; windows: WindowLabels }) {
  const { t, i18n } = useTranslation();
  const steps = mode === "profit" ? profitBridge(overview) : undefined;
  const categories = overview.changes.flatMap((row) => (row.category === null ? [] : [{ ...row, category: row.category }]));
  if (steps === undefined && categories.length === 0) return null;
  return (
    <OnDemand slot="result-calculation" label={t("dashboard.why.calculation")}>
      <div className="pt-2">
        {steps !== undefined ? (
          <ProfitBridge
            steps={steps}
            currency={overview.currency}
            periodLabel={windows.periodShort}
            comparisonLabel={windows.comparisonShort}
          />
        ) : (
          <CompareBars
            rows={categories.map((row) => ({
              key: row.category.code,
              label: localizedLabel(row.category, i18n.resolvedLanguage),
              value: row.periodMinor,
              comparison: row.comparisonMinor,
            }))}
            format={(minor) => formatMoney(minor, { currency: overview.currency })}
            periodLabel={windows.period}
            comparisonLabel={windows.comparison}
            comparisonText={(amount) => t("finance.overview.categories.versus", { amount })}
            otherLabel={(count) => t("finance.overview.categories.other", { count })}
          />
        )}
      </div>
    </OnDemand>
  );
}

/** Closed until someone asks for it. */
function OnDemand({ slot, label, children }: { slot: string; label: string; children: ReactNode }) {
  return (
    <details data-slot={slot} className="group border-t pt-2">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
        {label}
      </summary>
      {children}
    </details>
  );
}
