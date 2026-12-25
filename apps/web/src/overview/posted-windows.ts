import type { FinanceOverviewResponse } from "@routiq/contracts";
import type { useTranslation } from "react-i18next";

/** Which of an Overview's two windows hold posted entries: an empty one is unknown, never zero. */
export type PostedWindows = "both" | "period" | "comparison" | "neither";

export function postedWindows(counted: FinanceOverviewResponse["counted"]): PostedWindows {
  if (counted.postedEntries > 0) return counted.comparisonPostedEntries > 0 ? "both" : "period";
  return counted.comparisonPostedEntries > 0 ? "comparison" : "neither";
}

export const hasPeriod = (posted: PostedWindows | undefined): boolean => posted === "both" || posted === "period";

/** What a money tile says in place of a change when a window has nothing posted. */
export function postedHint(
  posted: PostedWindows,
  comparisonShort: string,
  t: ReturnType<typeof useTranslation>["t"],
): string | undefined {
  if (!hasPeriod(posted)) return t("finance.overview.change.nothingPosted");
  return posted === "period" ? t("finance.overview.change.nothingBefore", { period: comparisonShort }) : undefined;
}
