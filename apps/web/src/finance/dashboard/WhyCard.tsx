import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatMoney, localizedLabel, profitOrLoss, startOfSentence } from "@/lib/format.js";
import { useWindowLabels } from "@/overview/RangeBar.js";
import { MONEY_ROWS, MoneyRow } from "./MoneyRow.js";
import { MoneyCard, type MoneyPage } from "./money-page.js";
import type { DashboardMode } from "./money-view.js";
import { comparable } from "./comparison.js";

const CHANGES_SHOWN = 4;

/**
 * Why did it change? From the earlier result to this one, one change a line,
 * so the lines add up. A company that records no revenue reads its expenses.
 */
export function WhyCard({ page: { overview, mode } }: { page: Pick<MoneyPage, "overview" | "mode"> }) {
  const { t } = useTranslation();
  return (
    <MoneyCard
      slot="money-why"
      title={t("dashboard.cards.why.title")}
      detail={mode === "costs" ? t("trace.expenses") : undefined}
      ready={overview !== undefined}
    >
      {overview !== undefined &&
        (comparable(overview) ? (
          <Changes overview={overview} mode={mode} />
        ) : (
          <p className="text-muted-foreground">{t("dashboard.why.nothingBefore")}</p>
        ))}
    </MoneyCard>
  );
}

function Changes({ overview, mode }: { overview: FinanceOverviewResponse; mode: DashboardMode }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const windows = useWindowLabels(overview);
  const { currency, period, comparison } = overview;
  /** What the line did to the figure at the ends: an expense that grew takes money off the profit. */
  const effects = overview.changes
    .map((change) => ({ ...change, effect: mode === "profit" && change.kind === "CATEGORY" ? -change.changeMinor : change.changeMinor }))
    .filter((change) => change.effect !== 0 && (mode === "profit" || change.kind === "CATEGORY"))
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
  const shown = effects.slice(0, effects.length > CHANGES_SHOWN + 1 ? CHANGES_SHOWN : undefined);
  const others = effects.slice(shown.length);
  const change = (minor: number) => formatMoney(minor, { currency, sign: { context: "net" } });
  const end = (minor: number) =>
    mode === "profit" ? { amount: profitOrLoss(minor, { currency }).text, loss: minor < 0 } : { amount: formatMoney(minor, { currency }) };
  const resultOf = (window: { profitMinor: number | null; expenseMinor: number }) =>
    mode === "profit" ? (window.profitMinor ?? 0) : window.expenseMinor;
  return (
    <ul className={MONEY_ROWS}>
      <li>
        <MoneyRow total name={startOfSentence(windows?.comparisonShort ?? "", language)} {...end(resultOf(comparison))} />
      </li>
      {effects.length === 0 && (
        <li>
          <p className="flex min-h-11 items-center text-muted-foreground">{t("dashboard.why.same")}</p>
        </li>
      )}
      {shown.map((row) => {
        const revenue = row.category === null;
        const more = row.changeMinor > 0;
        const name = row.category === null ? t("trace.revenue") : localizedLabel(row.category, language);
        return (
          <li key={row.category?.code ?? "REVENUE"}>
            <TraceLink
              name={name}
              figure={{
                of: revenue ? "REVENUE" : "EXPENSE",
                from: period.from,
                to: period.to,
                ...(row.category === null ? {} : { category: row.category.code }),
              }}
            >
              <MoneyRow
                name={name}
                detail={t(`dashboard.why.${revenue ? (more ? "earnedMore" : "earnedLess") : more ? "spentMore" : "spentLess"}`)}
                amount={change(row.effect)}
              />
            </TraceLink>
          </li>
        );
      })}
      {others.length > 0 && (
        <li>
          <MoneyRow name={t("trace.rest")} amount={change(others.reduce((sum, row) => sum + row.effect, 0))} />
        </li>
      )}
      <li>
        <MoneyRow total name={startOfSentence(windows?.periodShort ?? "", language)} {...end(resultOf(period))} />
      </li>
    </ul>
  );
}
