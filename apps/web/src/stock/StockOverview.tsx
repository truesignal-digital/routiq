import { useTranslation } from "react-i18next";
import type { StockSummary } from "@routiq/contracts";
import { MetricStrip, moneyMetric, type MetricTiles } from "@/components/metric-strip.js";
import { ErrorState } from "@/components/page";
import { formatCount } from "@/lib/format.js";
import { useStockSummary } from "./useStockOverview.js";

type Translate = ReturnType<typeof useTranslation>["t"];

function stockTiles(summary: StockSummary | undefined, t: Translate, language: string | undefined): MetricTiles {
  const negative = summary?.negativeBalanceCount ?? 0;
  const tiles = [
    {
      id: "store-value",
      label: t("stock.overview.tiles.value"),
      ...moneyMetric(summary?.storeValueMinor, summary?.currency),
      // The value is the sum of the buckets, a part below zero included: say so.
      ...(negative > 0 ? { hint: t("stock.overview.tiles.valueIncludesFlagged", { count: negative }) } : {}),
      info: t("stock.overview.tiles.valueInfo"),
      link: { to: "/stock/parts" },
    },
    {
      id: "parts",
      label: t("stock.overview.tiles.parts"),
      value: summary === undefined ? null : formatCount(summary.partsInStock, language),
      ...(summary === undefined ? {} : { hint: t("stock.overview.tiles.partsHint", { count: summary.partCount }) }),
      link: { to: "/stock/parts" },
    },
    {
      id: "negative",
      label: t("stock.overview.tiles.negative"),
      value: summary === undefined ? null : formatCount(negative, language),
      tone: negative > 0 ? "warning" : "neutral",
      ...(negative > 0 ? { hint: t("stock.overview.tiles.negativeHint") } : {}),
      link: { to: "/stock/parts", search: { show: "negative" } },
    },
  ] as const;
  // Counts waiting (#759): Direction and the Administrateur decide them; Finance reads none (null).
  const waiting = summary?.countsWaiting;
  if (waiting === null || waiting === undefined) return tiles;
  return [
    ...tiles,
    {
      id: "counts-waiting",
      label: t("stock.overview.tiles.countsWaiting"),
      value: formatCount(waiting, language),
      tone: waiting > 0 ? "warning" : "neutral",
      ...(waiting > 0 ? { hint: t("stock.overview.tiles.countsWaitingHint") } : {}),
      link: { to: "/stock/counts" },
    },
  ] as const;
}

/**
 * Stock › Overview (#760, stock.html "Stock page"): what the store is worth,
 * how many parts it holds, how many are below zero and, for those who
 * decide counts, how many counts wait (#759). Server figures from
 * `/v1/stock/summary`; Direction, the Administrateur and Finance only.
 */
export function StockOverview() {
  const { t, i18n } = useTranslation();
  const summaryQuery = useStockSummary();
  const summary = summaryQuery.data;

  return (
    <div data-slot="stock-overview" className="flex flex-col gap-4">
      {summaryQuery.isError && (
        <ErrorState
          message={t("stock.overview.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void summaryQuery.refetch()}
        />
      )}
      <MetricStrip
        tiles={stockTiles(summary, t, i18n.resolvedLanguage)}
        isPending={summaryQuery.isPending}
        isError={summaryQuery.isError}
      />
      <p data-slot="stock-overview-counted" className="text-xs text-muted-foreground">
        {t("stock.overview.counted")}
      </p>
    </div>
  );
}
