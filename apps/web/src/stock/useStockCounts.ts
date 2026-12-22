import { getJson, withSearch } from "./stock-read.js";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { StockCountListResponse, StockCountStatus } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { listQueryOptions } from "../lib/list-query.js";
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { stockQueryKey } from "./useInventoryItems.js";

export interface StockCountsParams extends BranchScopedParams {
  /** SUBMITTED is "Counts waiting"; absent is every count. */
  status?: StockCountStatus | undefined;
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
  const url = withSearch("/v1/stock/counts", { status: params.status, branchId: params.branchId, cursor: params.cursor });
  return getJson(token, url, isStockCountList, "STOCK_COUNTS", signal, fetchImpl);
}

/** The counts of the stores in the caller's branches (#759), newest first, keyset paged. */
export function stockCountsQueryOptions(workspaceSlug: string | undefined, params: StockCountsParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "counts", params.status ?? "ALL", params.branchId ?? "ALL"],
    workspaceSlug,
    params,
    fetchStockCounts,
  );
}

export function useStockCounts(params: StockCountsParams) {
  const session = useActiveSession();
  return useInfiniteQuery(stockCountsQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}
