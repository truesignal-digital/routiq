import { useTranslation } from "react-i18next";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils.js";
import { OVERVIEW_RANGE_KEYS, paramOfRangeKey, type OverviewRangeParam } from "@/overview/range-params.js";

/**
 * This month, last month or 12 months, in words short enough for a phone: the
 * page says the exact dates. Three months shows only when an older link asks for it. The first row of tabs on a page is underlined; under a
 * page's own tabs it is boxed.
 */
export function PeriodChoice({
  range,
  onChange,
  underTabs = false,
}: {
  range: OverviewRangeParam | undefined;
  onChange: (range: OverviewRangeParam | undefined) => void;
  underTabs?: boolean;
}) {
  const { t } = useTranslation();
  const keys = OVERVIEW_RANGE_KEYS.filter((key) => key !== "3-months" || range === key);
  return (
    <div
      className={cn(
        "-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0",
        !underTabs && "shadow-[inset_0_-1px_0_var(--color-border)]",
      )}
    >
      <Tabs
        value={range ?? "month"}
        onValueChange={(value) => {
          const key = keys.find((known) => known === value);
          if (key !== undefined) onChange(paramOfRangeKey(key));
        }}
      >
        <TabsList
          aria-label={t("finance.overview.range.label")}
          variant={underTabs ? "default" : "line"}
          className={cn("w-max", !underTabs && "gap-6 p-0")}
        >
          {keys.map((key) => (
            <TabsTrigger
              key={key}
              value={key}
              className={cn("flex-none", underTabs ? "px-3" : "h-full px-0.5 group-data-horizontal/tabs:after:bottom-0")}
            >
              {t(key === "3-months" || key === "12-months" ? `finance.overview.rangeShort.${key}` : `finance.overview.range.${key}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}
