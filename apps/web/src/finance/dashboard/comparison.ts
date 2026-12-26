import type { FinanceOverviewResponse } from "@routiq/contracts";

/** Only these say the two windows can be compared; the others mean the books do not reach back that far. */
const COMPARABLE: ReadonlySet<string> = new Set(["AHEAD", "BEHIND", "FLAT"]);

export const comparable = ({ summary, counted }: Pick<FinanceOverviewResponse, "summary" | "counted">): boolean =>
  COMPARABLE.has(summary.template) && counted.comparisonPostedEntries > 0;
