import type { FinanceOverviewResponse, OverviewChange } from "@routiq/contracts";
import { postedWindows, type PostedWindows } from "@/overview/posted-windows.js";
import { singleMonth } from "@/overview/window-label.js";
import type { DashboardMode } from "./money-view.js";

/** Reasons named one by one; the smaller ones are counted, and open on demand. */
export const MAIN_REASONS = 3;

export interface ResultReason {
  key: string;
  /** Null for revenue. */
  category: OverviewChange["category"];
  periodMinor: number;
  comparisonMinor: number;
  changeMinor: number;
  /** What the change did to the result shown: to profit, or to expenses in the costs view. */
  effectMinor: number;
}

export interface ResultStory {
  posted: PostedWindows;
  /** Profit, or expenses in the costs view. */
  periodMinor: number;
  comparisonMinor: number;
  /**
   * With both windows posted, what changed the result, biggest change first.
   * With only the period posted, what the result is made of, biggest first.
   */
  reasons: ResultReason[];
  smaller: ResultReason[];
  /** The month a reason's entries can be opened on; undefined over several months. */
  month: string | undefined;
}

export function resultStory(overview: FinanceOverviewResponse, mode: DashboardMode): ResultStory {
  const posted = postedWindows(overview.counted);
  const result = (window: FinanceOverviewResponse["period"]) =>
    mode === "profit" ? (window.profitMinor ?? window.revenueMinor - window.expenseMinor) : window.expenseMinor;

  const size = (row: OverviewChange) => Math.abs(posted === "both" ? row.changeMinor : row.periodMinor);
  const rows =
    posted === "comparison" || posted === "neither"
      ? []
      : overview.changes
          .filter((row) => (mode === "profit" || row.kind === "CATEGORY") && size(row) !== 0)
          .sort((a, b) => size(b) - size(a));

  const reasons = rows.map((row): ResultReason => {
    const moved = posted === "both" ? row.changeMinor : row.periodMinor;
    return {
      key: row.category?.code ?? row.kind,
      category: row.category,
      periodMinor: row.periodMinor,
      comparisonMinor: row.comparisonMinor,
      changeMinor: row.changeMinor,
      effectMinor: mode === "profit" && row.kind === "CATEGORY" ? -moved : moved,
    };
  });

  return {
    posted,
    periodMinor: result(overview.period),
    comparisonMinor: result(overview.comparison),
    reasons: reasons.slice(0, MAIN_REASONS),
    smaller: reasons.slice(MAIN_REASONS),
    month: singleMonth(overview.period),
  };
}

export type StockMoveKey = "partsOnVehicles" | "countDifferences" | "receivedNotInvoiced";

/** The store's moves of the period that are not zero; none when the read withholds them. */
export function stockMoveRows(overview: FinanceOverviewResponse): { key: StockMoveKey; minor: number }[] {
  const { stockMoves } = overview;
  if (stockMoves === null) return [];
  return (["partsOnVehicles", "countDifferences", "receivedNotInvoiced"] as const)
    .map((key) => ({ key, minor: stockMoves[key].periodMinor }))
    .filter((row) => row.minor !== 0);
}
