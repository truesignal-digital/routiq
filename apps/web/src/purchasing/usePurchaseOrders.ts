import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type {
  PurchaseDeliveryListResponse,
  PurchaseExpectedItem,
  PurchaseLastPrice,
  PurchaseOrderDetail,
  PurchaseOrderListResponse,
  PurchaseOrderStatus,
} from "@routiq/contracts";
import { useMeContext } from "../auth/me.js";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";
import { retryUnlessNotFound } from "../lib/query-retry.js";
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { canReadPurchaseOrders } from "../stock/permissions.js";
import { getJson, withSearch } from "../stock/stock-read.js";
import { stockQueryKey } from "../stock/useInventoryItems.js";

export interface PurchaseOrdersParams extends BranchScopedParams {
  /** Absent is every order. */
  status?: PurchaseOrderStatus | undefined;
  /** A number, or a supplier's name. */
  search?: string | undefined;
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
  const url = withSearch("/v1/purchase-orders", {
    status: params.status,
    search: params.search,
    branchId: params.branchId,
    cursor: params.cursor,
  });
  return getJson(token, url, isPurchaseOrderList, "PURCHASE_ORDERS", signal, fetchImpl);
}

/** The orders delivered to the stores of the caller's branches, newest first, keyset paged. */
export function purchaseOrdersQueryOptions(workspaceSlug: string | undefined, params: PurchaseOrdersParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "orders", params.status ?? "ALL", params.branchId ?? "ALL", params.search ?? ""],
    workspaceSlug,
    params,
    fetchPurchaseOrders,
  );
}

export function usePurchaseOrders(params: PurchaseOrdersParams) {
  const session = useActiveSession();
  return useInfiniteQuery(purchaseOrdersQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}

export interface PurchaseDeliveriesParams extends BranchScopedParams {
  /** An order's number, a supplier's name or a delivery note's number. */
  search?: string | undefined;
}

function isPurchaseDeliveryList(value: unknown): value is PurchaseDeliveryListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value
  );
}

function fetchPurchaseDeliveries(
  token: string,
  params: PurchaseDeliveriesParams & { cursor?: string },
  signal?: AbortSignal,
): Promise<PurchaseDeliveryListResponse> {
  const url = withSearch("/v1/purchase-orders/deliveries", {
    search: params.search,
    branchId: params.branchId,
    cursor: params.cursor,
  });
  return getJson(token, url, isPurchaseDeliveryList, "PURCHASE_DELIVERIES", signal, fetch);
}

/** What suppliers delivered on the orders of the caller's branches, newest first, keyset paged. */
export function usePurchaseDeliveries(callerParams: PurchaseDeliveriesParams) {
  const slug = useActiveSession()?.workspaceSlug;
  const params = useBranchScopedParams(callerParams);
  return useInfiniteQuery(
    listQueryOptions(
      [...stockQueryKey(slug), "deliveries", params.search ?? "", params.branchId ?? "ALL"],
      slug,
      params,
      fetchPurchaseDeliveries,
    ),
  );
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

/** Every page of a list that is only useful whole. */
async function fetchEvery<T>(
  token: string,
  path: string,
  search: Record<string, string | undefined>,
  code: string,
  signal: AbortSignal | undefined,
): Promise<T[]> {
  const isPage = (value: unknown): value is { items: T[]; nextCursor: string | null } =>
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value;
  const all: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await getJson(token, withSearch(path, { ...search, cursor }), isPage, code, signal, fetch);
    all.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return all;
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
    queryFn: authed((token, signal) =>
      fetchEvery<PurchaseLastPrice>(token, "/v1/purchase-orders/last-prices", { supplierId }, "PURCHASE_LAST_PRICES", signal),
    ),
  });
}

/** Nothing is asked for a role that reads no order, or while Purchasing is off. */
function useExpectedQuery(params: BranchScopedParams, use: "page" | "form", wanted = true) {
  const slug = useActiveSession()?.workspaceSlug;
  const me = useMeContext();
  const { branchId } = useBranchScopedParams(params);
  return {
    queryKey: [...stockQueryKey(slug), "expected", use, branchId ?? "ALL"],
    enabled: wanted && slug !== undefined && canReadPurchaseOrders(me?.role, me?.enabledModules),
    queryFn: authed((token: string, signal: AbortSignal | undefined) =>
      fetchEvery<PurchaseExpectedItem>(token, "/v1/purchase-orders/expected", { branchId }, "PURCHASE_EXPECTED", signal),
    ),
  };
}

/** What is ordered and not in the store yet, item by item, for the branch in view. */
export function useExpectedItems(wanted = true) {
  return useQuery(useExpectedQuery({}, "page", wanted));
}

/** The same for the branch an order form delivers to, asked once per opening like the last prices. */
export function useExpectedOnOpening(branchId: string) {
  return useQuery({ ...useExpectedQuery({ branchId }, "form"), staleTime: "static", gcTime: 0 });
}
