import type { OverviewRange } from "@routiq/contracts";

/** The period picker's choices as the address spells them; this month is no parameter at all. */
export const OVERVIEW_RANGE_PARAMS = ["last-month", "3-months", "12-months"] as const;
export type OverviewRangeParam = (typeof OVERVIEW_RANGE_PARAMS)[number];

const RANGE_OF_PARAM: Record<OverviewRangeParam, OverviewRange> = {
  "last-month": "LAST_MONTH",
  "3-months": "THREE_MONTHS",
  "12-months": "TWELVE_MONTHS",
};

export function rangeFromParam(param: OverviewRangeParam | undefined): OverviewRange {
  return param === undefined ? "THIS_MONTH" : RANGE_OF_PARAM[param];
}

export type OverviewRangeKey = "month" | OverviewRangeParam;

/** The chips in order, this month first. */
export const OVERVIEW_RANGE_KEYS: readonly OverviewRangeKey[] = ["month", ...OVERVIEW_RANGE_PARAMS];

export function paramOfRangeKey(key: OverviewRangeKey): OverviewRangeParam | undefined {
  return key === "month" ? undefined : key;
}
