import type { ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatMoney, formatPercent, localizedLabel } from "@/lib/format.js";
import { wholeShares } from "@/lib/shares.js";
import { useWindowLabels } from "@/overview/RangeBar.js";
import { comparable } from "./comparison.js";
import { MoneyCard, type MoneyPage } from "./money-page.js";

/**
 * All the expenses of the period as one bar per category, the longest first:
 * a full bar would be everything spent. Each says what it was before, and
 * opens its entries. The rows add up to the expenses. Goods the store received
 * without an invoice are not an expense yet: they stand under the list,
 * outside its sum.
 */
export function WhereMoneyWent({ page: { overview } }: { page: Pick<MoneyPage, "overview"> }) {
  const { t } = useTranslation();
  const notInvoiced = overview?.stockMoves?.receivedNotInvoiced.periodMinor ?? 0;
  return (
    <MoneyCard slot="money-categories" title={t("dashboard.spending.title")} ready={overview !== undefined}>
      {overview !== undefined &&
        (overview.topExpenses.categories.length === 0 ? (
          <p className="text-muted-foreground">{t("dashboard.spending.empty")}</p>
        ) : (
          <Spending overview={overview} />
        ))}
      {notInvoiced > 0 && (
        <p className="mt-2 text-muted-foreground">
          {t("dashboard.spending.notInvoiced", { amount: formatMoney(notInvoiced, { currency: overview?.currency ?? "XAF" }) })}
        </p>
      )}
    </MoneyCard>
  );
}

function Spending({ overview }: { overview: FinanceOverviewResponse }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const { currency, period, topExpenses } = overview;
  const before = useWindowLabels(overview)?.comparisonShort ?? "";
  const canCompare = comparable(overview);
  const money = (minor: number) => formatMoney(minor, { currency });
  const share = (minor: number) => Math.min(100, Math.max(0, (minor / Math.max(1, period.expenseMinor)) * 100));
  const { categories, rest } = topExpenses;
  const percents = wholeShares(
    [...categories, ...(rest === null ? [] : [rest])].map((row) => row.expenseMinor),
    period.expenseMinor,
  );
  const window = { of: "EXPENSE", from: period.from, to: period.to } as const;
  const changeOf = (code: string) => overview.changes.find((change) => change.category?.code === code);
  return (
    <>
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span>
          <span className="text-muted-foreground">{t("dashboard.spending.total")}</span>{" "}
          <span className="font-semibold tabular-nums">{money(period.expenseMinor)}</span>
        </span>
        {canCompare && <span className="text-muted-foreground">{t("dashboard.spending.comparedWith", { period: before })}</span>}
      </p>
      <ul className="mt-2 flex flex-col">
        {categories.map((row, index) => {
          const name = localizedLabel(row, language);
          const change = canCompare ? changeOf(row.code) : undefined;
          return (
            <li key={row.code}>
              <TraceLink name={name} figure={{ ...window, category: row.code }}>
                <Row name={name} amount={money(row.expenseMinor)} share={share(row.expenseMinor)} percent={percents[index]}>
                  {change !== undefined && <Change change={change} money={money} />}
                </Row>
              </TraceLink>
            </li>
          );
        })}
        {rest !== null && (
          <li>
            <TraceLink
              name={t("trace.rest")}
              figure={{ ...window, exceptCategories: categories.map((row) => row.code) }}
            >
              <Row
                name={t("trace.rest")}
                amount={money(rest.expenseMinor)}
                share={share(rest.expenseMinor)}
                percent={percents[categories.length]}
              />
            </TraceLink>
          </li>
        )}
      </ul>
    </>
  );
}

function Row({
  name,
  amount,
  share,
  percent = Math.round(share),
  children,
}: {
  name: string;
  amount: string;
  /** The length of the bar. */
  share: number;
  /** The same in words: rounded with the other rows, so that they add up to 100. */
  percent?: number | undefined;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const said = share > 0 && share < 1 ? t("dashboard.spending.underOne") : formatPercent(percent, i18n.resolvedLanguage);
  return (
    <span className="-mx-2 flex flex-col gap-1.5 rounded-md px-2 py-2 hover:bg-muted/50">
      <span className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 truncate font-medium">{name}</span>
        <span className="shrink-0 font-medium tabular-nums">{amount}</span>
      </span>
      <span aria-hidden className="block h-2.5 rounded-[3px] bg-muted">
        <span className="block h-full rounded-[3px] bg-bar" style={{ width: `max(${share}%, 3px)` }} />
      </span>
      <span className="flex items-center justify-between gap-4 text-xs text-muted-foreground tabular-nums">
        <span>{said}</span>
        {children}
      </span>
    </span>
  );
}

function Change({
  change: { changeMinor, comparisonMinor },
  money,
}: {
  change: FinanceOverviewResponse["changes"][number];
  money: (minor: number) => string;
}) {
  const { t } = useTranslation();
  if (changeMinor === 0) return <span>{t("dashboard.spending.same")}</span>;
  if (comparisonMinor === 0) return <span>{t("dashboard.spending.new")}</span>;
  const more = changeMinor > 0;
  const Arrow = more ? ArrowUp : ArrowDown;
  return (
    <span className="inline-flex items-center gap-1">
      <Arrow className="size-3" aria-hidden />
      {t(more ? "dashboard.spending.more" : "dashboard.spending.less", { amount: money(Math.abs(changeMinor)) })}
    </span>
  );
}
