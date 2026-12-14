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
  const search = new URLSearchParams();
  if (params.group !== undefined) search.set("group", params.group);
  if (params.cursor !== undefined) search.set("cursor", params.cursor);
  const query = search.size === 0 ? "" : `?${search.toString()}`;
  const response = await fetchImpl(`/v1/inventory-items/${encodeURIComponent(params.itemId)}/movements${query}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`STOCK_MOVEMENTS_${response.status}`);
  const body: unknown = await response.json();
  if (!isStockMovementList(body)) throw new Error("STOCK_MOVEMENTS_SHAPE");
  return body;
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
    queryFn: authed(async (token, signal): Promise<StockIssueListResponse> => {
      const response = await fetch(`/v1/stock/issues?workOrderId=${encodeURIComponent(workOrderId)}`, {
        headers: { authorization: `Bearer ${token}` },
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) throw new Error(`STOCK_ISSUES_${response.status}`);
      const body: unknown = await response.json();
      if (!isStockIssueList(body)) throw new Error("STOCK_ISSUES_SHAPE");
      return body;
    }),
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
    queryFn: authed(async (token, signal): Promise<StockMovementDetail> => {
      const response = await fetch(`/v1/stock/movements/${encodeURIComponent(movementId)}`, {
        headers: { authorization: `Bearer ${token}` },
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) throw new Error(`STOCK_MOVEMENT_${response.status}`);
      const body: unknown = await response.json();
      if (!isStockMovementDetail(body)) throw new Error("STOCK_MOVEMENT_SHAPE");
      return body;
    }),
  });
}

export function useStockMovement(movementId: string) {
  const session = useActiveSession();
  return useQuery(stockMovementQueryOptions(session?.workspaceSlug, movementId));
}
