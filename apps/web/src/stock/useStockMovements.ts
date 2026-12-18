import { getJson, withSearch } from "./stock-read.js";
import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type {
  StockIssueListResponse,
  StockMovementDetail,
  StockMovementGroup,
  StockMovementListResponse,
} from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";
import { stockQueryKey } from "./useInventoryItems.js";

export function isStockMovementList(value: unknown): value is StockMovementListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value
  );
}

export function isStockMovementDetail(value: unknown): value is StockMovementDetail {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    typeof (value as { kind?: unknown }).kind === "string" &&
    Array.isArray((value as { evidence?: unknown }).evidence)
  );
}

export async function fetchPartMovements(
  token: string,
  params: { itemId: string; group?: StockMovementGroup | undefined; cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockMovementListResponse> {
  const url = withSearch(`/v1/inventory-items/${encodeURIComponent(params.itemId)}/movements`, {
    group: params.group, cursor: params.cursor,
  });
  return getJson(token, url, isStockMovementList, "STOCK_MOVEMENTS", signal, fetchImpl);
}

/**
 * A part's history: its receipts (#757) or its issues and returns (#758),
 * newest first, keyset paged (ADR-0003). Without a group, every movement.
 */
export function partMovementsQueryOptions(
  workspaceSlug: string | undefined,
  itemId: string,
  group?: StockMovementGroup | undefined,
) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "movements", itemId, group ?? "ALL"],
    workspaceSlug,
    group === undefined ? { itemId } : { itemId, group },
    fetchPartMovements,
  );
}

export function usePartMovements(itemId: string, group?: StockMovementGroup | undefined) {
  const session = useActiveSession();
  return useInfiniteQuery(partMovementsQueryOptions(session?.workspaceSlug, itemId, group));
}

function isStockIssueList(value: unknown): value is StockIssueListResponse {
  return typeof value === "object" && value !== null && Array.isArray((value as { items?: unknown }).items);
}

/** The parts a work order took from the store (#758), newest first. */
export function workOrderIssuesQueryOptions(workspaceSlug: string | undefined, workOrderId: string) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "work-order-issues", workOrderId],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, `/v1/stock/issues?workOrderId=${encodeURIComponent(workOrderId)}`, isStockIssueList, "STOCK_ISSUES", signal, fetch),
    ),
  });
}

export function useWorkOrderIssues(workOrderId: string, enabled = true) {
  const session = useActiveSession();
  const options = workOrderIssuesQueryOptions(session?.workspaceSlug, workOrderId);
  return useQuery({ ...options, enabled: options.enabled !== false && enabled });
}

/** One receipt, with its invoice entry, files and warranty. */
export function stockMovementQueryOptions(workspaceSlug: string | undefined, movementId: string) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "movement", movementId],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, `/v1/stock/movements/${encodeURIComponent(movementId)}`, isStockMovementDetail, "STOCK_MOVEMENT", signal, fetch),
    ),
  });
}

export function useStockMovement(movementId: string) {
  const session = useActiveSession();
  return useQuery(stockMovementQueryOptions(session?.workspaceSlug, movementId));
}
