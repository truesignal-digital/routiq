import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type {
  TransferAvailability,
  TransferOrderDetail,
  TransferOrderListResponse,
  TransferOrderStatus,
} from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";
import { retryUnlessNotFound } from "../lib/query-retry.js";
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { getJson, withSearch } from "./stock-read.js";
import { stockQueryKey } from "./useInventoryItems.js";

export interface TransferOrdersParams extends BranchScopedParams {
  /** Absent is every transfer. */
  status?: TransferOrderStatus | undefined;
  /** A number, or a branch's name. */
  search?: string | undefined;
}

export function isTransferOrderList(value: unknown): value is TransferOrderListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    Array.isArray((value as { companyBranches?: unknown }).companyBranches) &&
    "nextCursor" in value
  );
}

export function isTransferOrderDetail(value: unknown): value is TransferOrderDetail {
  if (typeof value !== "object" || value === null) return false;
  const { id, lines, confirmations, settlements } = value as Record<string, unknown>;
  return typeof id === "string" && Array.isArray(lines) && Array.isArray(confirmations) && Array.isArray(settlements);
}

export async function fetchTransferOrders(
  token: string,
  params: TransferOrdersParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<TransferOrderListResponse> {
  const url = withSearch("/v1/transfer-orders", {
    status: params.status,
    search: params.search,
    branchId: params.branchId,
    cursor: params.cursor,
  });
  return getJson(token, url, isTransferOrderList, "TRANSFER_ORDERS", signal, fetchImpl);
}

/** The transfers with an end in the caller's branches, newest first, keyset paged. */
export function transferOrdersQueryOptions(workspaceSlug: string | undefined, params: TransferOrdersParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "transfers", params.status ?? "ALL", params.branchId ?? "ALL", params.search ?? ""],
    workspaceSlug,
    params,
    fetchTransferOrders,
  );
}

export function useTransferOrders(params: TransferOrdersParams) {
  const session = useActiveSession();
  return useInfiniteQuery(transferOrdersQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}

/** One transfer with its lines and everything that happened to it. */
export function transferOrderQueryOptions(workspaceSlug: string | undefined, transferId: string) {
  return queryOptions<TransferOrderDetail>({
    queryKey: [...stockQueryKey(workspaceSlug), "transfer", transferId],
    // A transfer outside the caller's branches is a 404: show that at once.
    retry: retryUnlessNotFound,
    retryOnMount: false,
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, `/v1/transfer-orders/${encodeURIComponent(transferId)}`, isTransferOrderDetail, "TRANSFER_ORDER", signal, fetch),
    ),
  });
}

export function useTransferOrder(transferId: string) {
  const session = useActiveSession();
  return useQuery(transferOrderQueryOptions(session?.workspaceSlug, transferId));
}

function isTransferAvailability(value: unknown): value is TransferAvailability {
  return typeof (value as { available?: unknown } | null)?.available === "number";
}

/**
 * What the store of a branch can still give a new transfer of one item. Read
 * under the stock key, so anything that moves stock from this browser asks again.
 */
export function useTransferAvailability(sourceBranchCode: string, itemId: string | undefined) {
  const slug = useActiveSession()?.workspaceSlug;
  return useQuery({
    queryKey: [...stockQueryKey(slug), "transfer-availability", sourceBranchCode, itemId],
    enabled: slug !== undefined && sourceBranchCode !== "" && itemId !== undefined,
    staleTime: 0,
    queryFn: authed((token, signal) =>
      getJson(
        token,
        withSearch("/v1/transfer-orders/availability", { sourceBranchCode, itemId }),
        isTransferAvailability,
        "TRANSFER_AVAILABILITY",
        signal,
        fetch,
      ),
    ),
  });
}
