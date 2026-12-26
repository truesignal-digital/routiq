import { Link } from "@tanstack/react-router";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { useAssetOverview } from "@/assets/useAssetOverview.js";
import { ErrorState } from "@/components/page";
import { formatCount, formatMoney } from "@/lib/format.js";
import { useWindowLabels } from "@/overview/RangeBar.js";
import { rangeFromParam } from "@/overview/range-params.js";
import { useFleetUsage } from "@/overview/useFleetUsage.js";
import { CARD_LINK, MoneyCard, type MoneyPage } from "./money-page.js";

/** Can the fleet work, how far it went and what a km costs. A figure nobody recorded says so. */
export function FleetCard({ page: { overview, range } }: { page: Pick<MoneyPage, "overview" | "range"> }) {
  const { t } = useTranslation();
  const fleet = useAssetOverview();
  const usage = useFleetUsage(rangeFromParam(range));
  const failed = fleet.isError || usage.isError;
  return (
    <MoneyCard
      slot="money-fleet"
      title={t("dashboard.fleet.title")}
      ready={failed || (fleet.data !== undefined && usage.data !== undefined)}
      action={
        <Link to="/assets" className={CARD_LINK}>
          {t("dashboard.seeAll")}
        </Link>
      }
    >
      {failed ? (
        <ErrorState
          message={t("dashboard.fleet.loadFailed")}
          retryLabel={t("home.retry")}
          onRetry={() => {
            void fleet.refetch();
            void usage.refetch();
          }}
        />
      ) : (
        fleet.data !== undefined &&
        usage.data !== undefined && <Figures fleet={fleet.data} usage={usage.data} overview={overview} />
      )}
    </MoneyCard>
  );
}

function Figures({
  fleet,
  usage,
  overview,
}: {
  fleet: { canDrive: number; total: number };
  usage: NonNullable<ReturnType<typeof useFleetUsage>["data"]>;
  overview: FinanceOverviewResponse | undefined;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const before = useWindowLabels(overview)?.comparisonShort;
  const { km, money } = usage;
  const earlier = (value: string | undefined) =>
    value === undefined || before === undefined ? undefined : t("dashboard.result.before", { period: before, result: value });
  const perKm = (minor: number | null) => (minor === null || money === null ? undefined : formatMoney(minor, { currency: money.currency }));
  const kmOf = (window: { knownKm: number; knownVehicles: number }) =>
    window.knownVehicles === 0 ? undefined : t("dashboard.fleet.km", { km: formatCount(window.knownKm, language) });
  return (
    <dl className="flex flex-col divide-y">
      <Figure name={t("dashboard.fleet.canDrive")} value={t("dashboard.fleet.of", { count: fleet.canDrive, total: fleet.total })} />
      {km !== null && (
        <Figure
          name={t("dashboard.fleet.distance")}
          value={kmOf(km.period) ?? t("dashboard.fleet.notKnown")}
          detail={
            km.period.knownVehicles < km.period.vehicles
              ? t("overview.usage.kmKnown", { known: km.period.knownVehicles, total: km.period.vehicles })
              : earlier(kmOf(km.comparison))
          }
        />
      )}
      {money !== null && (
        <Figure
          name={t("dashboard.fleet.costPerKm")}
          value={perKm(money.period.costPerKmMinor) ?? t("dashboard.fleet.notKnown")}
          detail={earlier(perKm(money.comparison.costPerKmMinor))}
        />
      )}
    </dl>
  );
}

function Figure({ name, value, detail }: { name: string; value: string; detail?: string | undefined }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 py-2">
      <dt>{name}</dt>
      <dd className="m-0 text-right">
        <span className="block text-base font-semibold tabular-nums">{value}</span>
        {detail !== undefined && <span className="block text-xs text-muted-foreground tabular-nums">{detail}</span>}
      </dd>
    </div>
  );
}
