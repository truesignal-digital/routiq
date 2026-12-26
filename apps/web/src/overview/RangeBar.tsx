import type { FinanceOverviewResponse } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { FilterChips } from "@/components/filter-chips";
import { formatDateTime, startOfSentence } from "@/lib/format.js";
import { useBranchScope } from "@/shell/branch-scope.js";
import { OVERVIEW_RANGE_KEYS, paramOfRangeKey, type OverviewRangeParam } from "./range-params.js";
import { partialWindows, windowLabel } from "./window-label.js";

type OverviewWindows = Pick<FinanceOverviewResponse, "range" | "period" | "comparison">;

/** An Overview's two windows in words, long for sentences and short for a tile. */
export function useWindowLabels(overview: OverviewWindows | undefined) {
  const { i18n } = useTranslation();
  if (overview === undefined) return undefined;
  const language = i18n.resolvedLanguage;
  return {
    period: windowLabel(overview.period, overview.range, language),
    comparison: windowLabel(overview.comparison, overview.range, language),
    periodShort: windowLabel(overview.period, overview.range, language, "short"),
    comparisonShort: windowLabel(overview.comparison, overview.range, language, "short"),
  };
}

export type WindowLabels = NonNullable<ReturnType<typeof useWindowLabels>>;

/**
 * The period picker and what every figure below it is read over: the period,
 * what it is compared with and whether either month is still partial, the
 * branches counted and when the server read them.
 */
export function RangeBar({
  overview,
  range,
  onChange,
  slot,
}: {
  overview: (OverviewWindows & Pick<FinanceOverviewResponse, "asOf">) | undefined;
  range: OverviewRangeParam | undefined;
  onChange: (range: OverviewRangeParam | undefined) => void;
  slot: string;
}) {
  const { t, i18n } = useTranslation();
  const windows = useWindowLabels(overview);
  const branch = useBranchScope();
  return (
    <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between lg:gap-6">
      <div className="lg:shrink-0">
        <FilterChips
          label={t("finance.overview.range.label")}
          value={range ?? "month"}
          options={OVERVIEW_RANGE_KEYS.map((key) => ({ key, label: t(`finance.overview.range.${key}`) }))}
          onChange={(key) => onChange(paramOfRangeKey(key))}
        />
      </div>
      {overview !== undefined && windows !== undefined && (
        <div data-slot={slot} className="flex min-w-0 flex-col gap-0.5 text-sm text-muted-foreground lg:text-right">
          <p>
            {startOfSentence(
              t("finance.overview.period", { period: windows.period, comparison: windows.comparison }),
              i18n.resolvedLanguage,
            )}{" "}
            {t(`finance.overview.partial.${partialWindows(overview.period, overview.comparison)}`, {
              period: windows.period,
              comparison: windows.comparison,
            })}
          </p>
          <p data-slot="overview-scope">
            {t("finance.overview.scope", {
              branch: branch.scoped ? branch.label : t("shell.branch.all"),
              time: formatDateTime(overview.asOf, i18n.resolvedLanguage),
            })}
          </p>
        </div>
      )}
    </div>
  );
}
