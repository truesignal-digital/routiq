import { getJson, withSearch } from "./stock-read.js";
import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { StockCountListResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";
import { standingQuery, type CountStanding } from "./count-standing.js";
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { stockQueryKey } from "./useInventoryItems.js";

export interface StockCountsParams extends BranchScopedParams {
  /** Absent is every count. */
  standing?: CountStanding | undefined;
  /** One count, wherever it stands in the list. */
  countId?: string | undefined;
}

export function isStockCountList(value: unknown): value is StockCountListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value
  );
}

export async function fetchStockCounts(
  token: string,
  params: StockCountsParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockCountListResponse> {
  const url = withSearch("/v1/stock/counts", { ...standingQuery(params.standing), countId: params.countId, branchId: params.branchId, cursor: params.cursor });
  return getJson(token, url, isStockCountList, "STOCK_COUNTS", signal, fetchImpl);
}

/** The counts of the stores in the caller's branches (#759), newest first, keyset paged. */
export function stockCountsQueryOptions(workspaceSlug: string | undefined, params: StockCountsParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "counts", params.standing ?? "ALL", params.branchId ?? "ALL"],
    workspaceSlug,
    params,
    fetchStockCounts,
  );
}

export function useStockCounts(params: StockCountsParams) {
  const session = useActiveSession();
  return useInfiniteQuery(stockCountsQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}

/**
 * The one count a link names. No filter, page or branch chosen in the shell
 * hides it; the server still answers only for the reader's own branches.
 */
export function stockCountQueryOptions(workspaceSlug: string | undefined, countId: string | undefined) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "count", countId],
    enabled: workspaceSlug !== undefined && countId !== undefined,
    queryFn: authed(async (token, signal) => {
      const { items } = await fetchStockCounts(token, { countId }, signal);
      return items.find((count) => count.id === countId) ?? null;
    }),
  });
}

export function useStockCount(countId: string | undefined) {
  const session = useActiveSession();
  return useQuery(stockCountQueryOptions(session?.workspaceSlug, countId));
}
