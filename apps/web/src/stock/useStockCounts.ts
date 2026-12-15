import { useInfiniteQuery } from "@tanstack/react-query";
import type { StockCountListResponse, StockCountStatus } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { listQueryOptions } from "../lib/list-query.js";
import { stockQueryKey } from "./useInventoryItems.js";

export interface StockCountsParams {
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
  const search = new URLSearchParams();
  if (params.status !== undefined) search.set("status", params.status);
  if (params.cursor !== undefined) search.set("cursor", params.cursor);
  const query = search.size === 0 ? "" : `?${search.toString()}`;
  const response = await fetchImpl(`/v1/stock/counts${query}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`STOCK_COUNTS_${response.status}`);
  const body: unknown = await response.json();
  if (!isStockCountList(body)) throw new Error("STOCK_COUNTS_SHAPE");
  return body;
}

/** The counts of the stores in the caller's branches (#759), newest first, keyset paged. */
export function stockCountsQueryOptions(workspaceSlug: string | undefined, params: StockCountsParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "counts", params.status ?? "ALL"],
    workspaceSlug,
    params.status === undefined ? {} : { status: params.status },
    fetchStockCounts,
  );
}

export function useStockCounts(params: StockCountsParams) {
  const session = useActiveSession();
  return useInfiniteQuery(stockCountsQueryOptions(session?.workspaceSlug, params));
}
