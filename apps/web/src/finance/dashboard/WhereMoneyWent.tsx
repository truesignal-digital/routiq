import { useTranslation } from "react-i18next";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatMoney, localizedLabel } from "@/lib/format.js";
import { MONEY_ROWS, MoneyRow } from "./MoneyRow.js";
import { MoneyCard, type MoneyPage } from "./money-page.js";

/**
 * The largest expense categories, then everything else, so the rows add up to
 * the expenses. Goods the store received without an invoice are not an expense
 * yet: they stand under the list, outside its sum.
 */
export function WhereMoneyWent({ page: { overview } }: { page: Pick<MoneyPage, "overview"> }) {
  const { t, i18n } = useTranslation();
  const money = (minor: number) => formatMoney(minor, { currency: overview?.currency ?? "XAF" });
  const rows = overview?.topExpenses.categories ?? [];
  const rest = overview?.topExpenses.rest ?? null;
  const notInvoiced = overview?.stockMoves?.receivedNotInvoiced.periodMinor ?? 0;
  return (
    <MoneyCard slot="money-categories" title={t("dashboard.spending.title")} ready={overview !== undefined}>
      {overview !== undefined &&
        (rows.length === 0 ? (
          <p className="text-muted-foreground">{t("dashboard.spending.empty")}</p>
        ) : (
          <ul className={MONEY_ROWS}>
            {rows.map((row) => {
              const name = localizedLabel(row, i18n.resolvedLanguage);
              return (
                <li key={row.code}>
                  <TraceLink
                    name={name}
                    figure={{ of: "EXPENSE", from: overview.period.from, to: overview.period.to, category: row.code }}
                  >
                    <MoneyRow name={name} amount={money(row.expenseMinor)} />
                  </TraceLink>
                </li>
              );
            })}
            {rest !== null && (
              <li>
                <TraceLink
                  name={t("trace.rest")}
                  figure={{
                    of: "EXPENSE",
                    from: overview.period.from,
                    to: overview.period.to,
                    exceptCategories: rows.map((row) => row.code),
                  }}
                >
                  <MoneyRow name={t("trace.rest")} amount={money(rest.expenseMinor)} />
                </TraceLink>
              </li>
            )}
          </ul>
        ))}
      {notInvoiced > 0 && (
        <p className="text-muted-foreground">{t("dashboard.spending.notInvoiced", { amount: money(notInvoiced) })}</p>
      )}
    </MoneyCard>
  );
}
