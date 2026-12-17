import { keepPreviousData, queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { InventoryItem, InventoryItemDetail, InventoryItemListResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";

/** Every Stock read hangs off one key prefix, so one write refreshes all of them. */
export function stockQueryKey(workspaceSlug: string | undefined): unknown[] {
  return ["ws", workspaceSlug, "stock"];
}

export interface InventoryItemsParams {
  q?: string;
  includeInactive?: boolean;
  limit?: number;
}

function itemsUrl(params: InventoryItemsParams & { cursor?: string }): string {
  const search = new URLSearchParams();
  if (params.q !== undefined && params.q.trim() !== "") search.set("q", params.q.trim());
  if (params.includeInactive === true) search.set("includeInactive", "true");
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.cursor !== undefined) search.set("cursor", params.cursor);
  const query = search.toString();
  return query === "" ? "/v1/inventory-items" : `/v1/inventory-items?${query}`;
}

export function isInventoryItemList(value: unknown): value is InventoryItemListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value
  );
}

export async function fetchInventoryItems(
  token: string,
  params: InventoryItemsParams & { cursor?: string } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<InventoryItemListResponse> {
  const response = await fetchImpl(itemsUrl(params), {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`INVENTORY_ITEMS_${response.status}`);
  const body: unknown = await response.json();
  if (!isInventoryItemList(body)) throw new Error("INVENTORY_ITEMS_SHAPE");
  return body;
}

/** The Parts tab's list, by name, keyset paged (ADR-0003). */
export function inventoryItemsQueryOptions(workspaceSlug: string | undefined, params: InventoryItemsParams) {
  return listQueryOptions(
    [...stockQueryKey(workspaceSlug), "items", params],
    workspaceSlug,
    params,
    fetchInventoryItems,
  );
}

export function useInventoryItems(params: InventoryItemsParams = {}) {
  const session = useActiveSession();
  return useInfiniteQuery(inventoryItemsQueryOptions(session?.workspaceSlug, params));
}

/** How many matches the picker shows at once; typing more narrows them. */
export const PICKER_LIMIT = 20;

/**
 * The part picker's search as you type: one page of matches for what was
 * typed, active parts only. The previous answer stays on screen while the
 * next one loads, so the list does not flicker on every key.
 */
export function partSearchQueryOptions(workspaceSlug: string | undefined, q: string) {
  const params = { q, limit: PICKER_LIMIT };
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "search", q.trim()],
    enabled: workspaceSlug !== undefined,
    placeholderData: keepPreviousData,
    queryFn: authed(async (token, signal): Promise<InventoryItem[]> =>
      (await fetchInventoryItems(token, params, signal)).items,
    ),
  });
}

export function usePartSearch(q: string, enabled = true) {
  const session = useActiveSession();
  const options = partSearchQueryOptions(session?.workspaceSlug, q);
  return useQuery({ ...options, enabled: options.enabled !== false && enabled });
}

function isInventoryItem(value: unknown): value is InventoryItemDetail {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    Array.isArray((value as { onHand?: unknown }).onHand)
  );
}

/** One part, as its edit form needs it (its version included), with its balance per store. */
export function inventoryItemQueryOptions(workspaceSlug: string | undefined, itemId: string | undefined) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "item", itemId],
    enabled: workspaceSlug !== undefined && itemId !== undefined,
    queryFn: authed(async (token, signal): Promise<InventoryItemDetail> => {
      const response = await fetch(`/v1/inventory-items/${encodeURIComponent(itemId ?? "")}`, {
        headers: { authorization: `Bearer ${token}` },
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) throw new Error(`INVENTORY_ITEM_${response.status}`);
      const body: unknown = await response.json();
      if (!isInventoryItem(body)) throw new Error("INVENTORY_ITEM_SHAPE");
      return body;
    }),
  });
}

export function useInventoryItem(itemId: string | undefined) {
  const session = useActiveSession();
  return useQuery(inventoryItemQueryOptions(session?.workspaceSlug, itemId));
}
