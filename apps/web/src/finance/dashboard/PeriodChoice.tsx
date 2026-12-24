import { useTranslation } from "react-i18next";
import { FilterChips } from "@/components/filter-chips";
import { OVERVIEW_RANGE_KEYS, paramOfRangeKey, type OverviewRangeParam } from "@/overview/range-params.js";

/** This month, last month or 12 months. Three months shows only when an older link asks for it. */
export function PeriodChoice({
  range,
  onChange,
}: {
  range: OverviewRangeParam | undefined;
  onChange: (range: OverviewRangeParam | undefined) => void;
}) {
  const { t } = useTranslation();
  return (
    <FilterChips
      label={t("finance.overview.range.label")}
      value={range ?? "month"}
      options={OVERVIEW_RANGE_KEYS.filter((key) => key !== "3-months" || range === key).map((key) => ({
        key,
        label: t(`finance.overview.range.${key}`),
      }))}
      onChange={(key) => onChange(paramOfRangeKey(key))}
    />
  );
}
