import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type {
  PurchaseLastPrice,
  PurchaseLastPriceListResponse,
  PurchaseOrderDetail,
  PurchaseOrderListResponse,
  PurchaseOrderStatus,
} from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";
import { retryUnlessNotFound } from "../lib/query-retry.js";
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { getJson, withSearch } from "../stock/stock-read.js";
import { stockQueryKey } from "../stock/useInventoryItems.js";

export interface PurchaseOrdersParams extends BranchScopedParams {
  /** Absent is every order. */
  status?: PurchaseOrderStatus | undefined;
}

export function isPurchaseOrderList(value: unknown): value is PurchaseOrderListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value
  );
}

export function isPurchaseOrderDetail(value: unknown): value is PurchaseOrderDetail {
  if (typeof value !== "object" || value === null) return false;
  const { id, lines, revisions } = value as Record<string, unknown>;
  return typeof id === "string" && Array.isArray(lines) && Array.isArray(revisions);
}

export async function fetchPurchaseOrders(
  token: string,
  params: PurchaseOrdersParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<PurchaseOrderListResponse> {
  const url = withSearch("/v1/purchase-orders", { status: params.status, branchId: params.branchId, cursor: params.cursor });
  return getJson(token, url, isPurchaseOrderList, "PURCHASE_ORDERS", signal, fetchImpl);
}

/** The orders delivered to the stores of the caller's branches, newest first, keyset paged. */
export function purchaseOrdersQueryOptions(workspaceSlug: string | undefined, params: PurchaseOrdersParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "orders", params.status ?? "ALL", params.branchId ?? "ALL"],
    workspaceSlug,
    params,
    fetchPurchaseOrders,
  );
}

export function usePurchaseOrders(params: PurchaseOrdersParams) {
  const session = useActiveSession();
  return useInfiniteQuery(purchaseOrdersQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}

/** One order with its lines and every version sent. */
export function purchaseOrderQueryOptions(workspaceSlug: string | undefined, orderId: string) {
  return queryOptions<PurchaseOrderDetail>({
    queryKey: [...stockQueryKey(workspaceSlug), "order", orderId],
    // An order outside the caller's branches is a 404: show that at once.
    retry: retryUnlessNotFound,
    retryOnMount: false,
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, `/v1/purchase-orders/${encodeURIComponent(orderId)}`, isPurchaseOrderDetail, "PURCHASE_ORDER", signal, fetch),
    ),
  });
}

/** `allowed` false asks the server for nothing: the viewer may not open orders, or the module is off. */
export function usePurchaseOrder(orderId: string, allowed: boolean) {
  const session = useActiveSession();
  return useQuery({
    ...purchaseOrderQueryOptions(session?.workspaceSlug, orderId),
    enabled: allowed && session !== undefined,
  });
}

function isLastPriceList(value: unknown): value is PurchaseLastPriceListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value
  );
}

async function fetchLastPurchasePrices(
  token: string,
  supplierId: string,
  signal: AbortSignal | undefined,
): Promise<PurchaseLastPrice[]> {
  const prices: PurchaseLastPrice[] = [];
  let cursor: string | undefined;
  do {
    const url = withSearch("/v1/purchase-orders/last-prices", { supplierId, cursor });
    const page = await getJson(token, url, isLastPriceList, "PURCHASE_LAST_PRICES", signal, fetch);
    prices.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return prices;
}

/**
 * What each item cost on the latest approved order to this supplier; asks
 * nothing until there is one. Asked once per supplier each time a form opens:
 * a command waits for the stock reads it invalidates, and a slow or failing
 * price lookup must not hold up the form that sent it.
 */
export function useLastPurchasePrices(supplierId: string | undefined) {
  const slug = useActiveSession()?.workspaceSlug;
  return useQuery({
    queryKey: [...stockQueryKey(slug), "last-prices", supplierId],
    enabled: slug !== undefined && supplierId !== undefined,
    staleTime: "static",
    gcTime: 0,
    queryFn: authed((token, signal) => fetchLastPurchasePrices(token, supplierId!, signal)),
  });
}
