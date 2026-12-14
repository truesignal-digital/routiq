import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { StockMovementDetail, StockMovementListResponse } from "@routiq/contracts";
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
  params: { itemId: string; cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockMovementListResponse> {
  const query = params.cursor === undefined ? "" : `?cursor=${encodeURIComponent(params.cursor)}`;
  const response = await fetchImpl(`/v1/inventory-items/${encodeURIComponent(params.itemId)}/movements${query}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`STOCK_MOVEMENTS_${response.status}`);
  const body: unknown = await response.json();
  if (!isStockMovementList(body)) throw new Error("STOCK_MOVEMENTS_SHAPE");
  return body;
}

/** A part's receipts history (#757): newest first, keyset paged (ADR-0003). */
export function partMovementsQueryOptions(workspaceSlug: string | undefined, itemId: string) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "movements", itemId],
    workspaceSlug,
    { itemId },
    fetchPartMovements,
  );
}

export function usePartMovements(itemId: string) {
  const session = useActiveSession();
  return useInfiniteQuery(partMovementsQueryOptions(session?.workspaceSlug, itemId));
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
