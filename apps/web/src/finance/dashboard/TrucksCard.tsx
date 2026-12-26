import { Link } from "@tanstack/react-router";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { useAssetOverview } from "@/assets/useAssetOverview.js";
import { useMeContext } from "@/auth/me.js";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import type { MoneyFigure } from "@/finance/money-trace/useMoneyTrace.js";
import { formatMoney, profitOrLoss } from "@/lib/format.js";
import { contributes } from "@/modules/manifest.js";
import { MONEY_ROWS, MoneyRow } from "./MoneyRow.js";
import { CARD_LINK, MoneyCard, type MoneyPage } from "./money-page.js";
import { notPosted, type DashboardMode } from "./money-view.js";

/**
 * How many can drive, then what each brought in or cost: losses first, the
 * best after, company costs, and a total equal to the result above. A truck's
 * cost includes the parts it took from the store, which the company counted
 * when the store bought them: then one sentence says so in place of a total
 * the rows would not add up to. Absent without the Vehicles module.
 */
export function TrucksCard({
  page: { overview, mode, range },
  withFleet = false,
}: {
  page: MoneyPage;
  /** The fleet's card is on the same page and says how many can drive. */
  withFleet?: boolean;
}) {
  const { t } = useTranslation();
  const me = useMeContext();
  const showFleet = contributes("homeCards", "assets", me?.enabledModules);
  const fleet = useAssetOverview(showFleet && !withFleet).data;
  if (!showFleet || (overview !== undefined && overview.topVehicles === null)) return null;
  return (
    <MoneyCard
      slot="money-vehicles"
      title={t("dashboard.trucks.title")}
      ready={overview !== undefined}
      action={
        <Link to="/profit-by-vehicle" search={{ range }} className={CARD_LINK}>
          {t("dashboard.seeAll")}
        </Link>
      }
    >
      {!withFleet && fleet !== undefined && fleet.total > 0 && (
        <Link to="/assets" className="inline-flex min-h-11 items-center underline underline-offset-4">
          {t("dashboard.trucks.canDrive", { count: fleet.canDrive, total: fleet.total })}
        </Link>
      )}
      {overview !== undefined && <VehicleRows overview={overview} mode={mode} />}
    </MoneyCard>
  );
}

function VehicleRows({ overview, mode }: { overview: FinanceOverviewResponse; mode: DashboardMode }) {
  const { t } = useTranslation();
  const { currency, period, topVehicles, companyProfit } = overview;
  const company = companyProfit?.period;
  if (topVehicles === null || company === undefined) return null;
  const nothingCounted = notPosted(overview, company.partsFromStoreMinor);
  if (nothingCounted || (topVehicles.vehicles.length === 0 && company.ordinaryCompanyCostsMinor === 0)) {
    return <p className="text-muted-foreground">{t("dashboard.trucks.empty")}</p>;
  }
  const figure = (narrowed: Partial<MoneyFigure>): MoneyFigure => ({
    of: mode === "profit" ? "PROFIT" : "EXPENSE",
    from: period.from,
    to: period.to,
    ...narrowed,
  });
  const cost = (minor: number) => formatMoney(minor, { currency });
  /** A vehicle's result, called a loss when it is one; its cost for a company with no revenue. */
  const result = (row: { profitMinor: number; expenseMinor: number }) => {
    if (mode === "costs") return { amount: cost(row.expenseMinor) };
    const { text, amount, kind } = profitOrLoss(row.profitMinor, { currency });
    return { amount: kind === "loss" ? text : amount, loss: kind === "loss" };
  };
  const total = profitOrLoss(company.companyProfitMinor, { currency });
  /** Taken off the trucks' results, so signed; among expenses it is one more amount. */
  const companyCosts =
    mode === "profit"
      ? formatMoney(-company.ordinaryCompanyCostsMinor, { currency, sign: { context: "net" } })
      : cost(company.ordinaryCompanyCostsMinor);
  return (
    <>
      <ul className={MONEY_ROWS}>
        {topVehicles.vehicles.map((row) => (
          <li key={row.assetId}>
            <TraceLink name={row.assetCode} figure={figure({ assetId: row.assetId })}>
              <MoneyRow name={row.assetCode} detail={row.registrationNumber ?? undefined} {...result(row)} />
            </TraceLink>
          </li>
        ))}
        {topVehicles.others !== null && (
          <li>
            <MoneyRow
              name={t("dashboard.trucks.others", { count: topVehicles.others.vehicleCount })}
              {...result(topVehicles.others)}
            />
          </li>
        )}
        {mode === "profit" && company.revenueWithoutVehicleMinor !== 0 && (
          <li>
            <TraceLink name={t("trace.revenueNoVehicle")} figure={figure({ of: "REVENUE", assetId: "NONE" })}>
              <MoneyRow name={t("trace.revenueNoVehicle")} amount={cost(company.revenueWithoutVehicleMinor)} />
            </TraceLink>
          </li>
        )}
        {company.ordinaryCompanyCostsMinor !== 0 && (
          <li>
            <TraceLink name={t("trace.companyCosts")} figure={figure({ of: "EXPENSE", assetId: "NONE" })}>
              <MoneyRow name={t("trace.companyCosts")} amount={companyCosts} />
            </TraceLink>
          </li>
        )}
        {company.partsFromStoreMinor === 0 && (
          <li>
            <MoneyRow
              total
              name={mode === "profit" ? total.label : t("trace.expenses")}
              amount={mode === "profit" ? total.amount : cost(period.expenseMinor)}
              loss={mode === "profit" && total.kind === "loss"}
            />
          </li>
        )}
      </ul>
      {company.partsFromStoreMinor !== 0 && (
        <p className="text-muted-foreground">
          {t("dashboard.trucks.partsFromStore", { amount: cost(company.partsFromStoreMinor) })}
        </p>
      )}
    </>
  );
}
