import type { StockCountListItem, StockCountListQuery, StockCountStatus } from "@routiq/contracts";

/**
 * Where a count stands, in every place that shows one: its status, except that
 * a waiting count the stock moved past can no longer be approved, only made
 * again. The server says so with `stale` (`isStockCountStale`).
 */
export type CountStanding = StockCountStatus | "RECOUNT";

export function countStanding(count: Pick<StockCountListItem, "status" | "stale">): CountStanding {
  return count.status === "SUBMITTED" && count.stale ? "RECOUNT" : count.status;
}

/** The counts that stand there, as the read filters them. */
export function standingQuery(standing: CountStanding | undefined): Pick<StockCountListQuery, "status" | "stale"> {
  if (standing === "RECOUNT") return { status: "SUBMITTED", stale: "true" };
  if (standing === "SUBMITTED") return { status: "SUBMITTED", stale: "false" };
  return standing === undefined ? {} : { status: standing };
}
