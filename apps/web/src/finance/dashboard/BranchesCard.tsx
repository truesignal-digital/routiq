import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatMoney, profitOrLoss } from "@/lib/format.js";
import { useAmbientBranchId } from "@/shell/branch-context.js";
import { branchRows, byBranchValue, hasVehicles } from "./BranchProfit.js";
import { MONEY_ROWS, MoneyRow } from "./MoneyRow.js";
import { CARD_LINK, MoneyCard, type MoneyPage } from "./money-page.js";

/**
 * The result of each branch with vehicles, the best first; a branch opens its
 * vehicles, "See all" every branch with its revenue and expenses.
 */
export function BranchesCard({ page: { overview, mode, range } }: { page: MoneyPage }) {
  const { t } = useTranslation();
  const branchId = useAmbientBranchId();
  if (overview?.branches === null) return null;
  const currency = overview?.currency ?? "XAF";
  const rows = overview === undefined ? [] : byBranchValue(branchRows(overview, branchId).filter(hasVehicles), mode);
  const result = (row: (typeof rows)[number]) => {
    if (!row.hasEntries) return { amount: t("finance.overview.change.nothingPosted"), quiet: true };
    if (mode === "costs") return { amount: formatMoney(row.expenseMinor, { currency }) };
    const { text, amount, kind } = profitOrLoss(row.vehicleProfitMinor, { currency });
    return kind === "loss" ? { amount: text, loss: true } : { amount };
  };
  return (
    <MoneyCard
      slot="money-branches"
      title={t("dashboard.cards.branches.title")}
      detail={t(`dashboard.branches.measure.${mode}`)}
      ready={overview !== undefined}
      action={
        <Link to="/profit-by-branch" search={{ range }} className={CARD_LINK}>
          {t("dashboard.seeAll")}
        </Link>
      }
    >
      {overview !== undefined &&
        (rows.length === 0 || overview.counted.postedEntries === 0 ? (
          <p className="text-muted-foreground">
            {t(rows.length === 0 ? "dashboard.branches.empty" : "dashboard.result.noEntries")}
          </p>
        ) : (
          <ul className={MONEY_ROWS}>
            {rows.map((row) => (
              <li key={row.branchId}>
                <TraceLink
                  name={row.name}
                  figure={{
                    of: mode === "profit" ? "PROFIT" : "EXPENSE",
                    by: "VEHICLE",
                    vehicleBranchId: row.branchId,
                    from: overview.period.from,
                    to: overview.period.to,
                  }}
                >
                  <MoneyRow
                    name={row.name}
                    detail={t("dashboard.branches.vehicleCount", { count: row.vehicleCount })}
                    {...result(row)}
                  />
                </TraceLink>
              </li>
            ))}
          </ul>
        ))}
    </MoneyCard>
  );
}
