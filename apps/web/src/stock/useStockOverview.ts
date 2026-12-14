import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type {
  StockLedgerResponse,
  StockLevelFilter,
  StockLevelListResponse,
  StockMovementKind,
  StockSummary,
} from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed, listQueryOptions } from "../lib/list-query.js";
import { stockQueryKey } from "./useInventoryItems.js";

function isStockSummary(value: unknown): value is StockSummary {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { storeValueMinor?: unknown }).storeValueMinor === "number" &&
    typeof (value as { negativeBalanceCount?: unknown }).negativeBalanceCount === "number"
  );
}

export function isStockLevelList(value: unknown): value is StockLevelListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value &&
    typeof (value as { valueShown?: unknown }).valueShown === "boolean"
  );
}

export function isStockLedger(value: unknown): value is StockLedgerResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value &&
    typeof (value as { valueShown?: unknown }).valueShown === "boolean"
  );
}

async function getJson<T>(
  token: string,
  url: string,
  is: (value: unknown) => value is T,
  code: string,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`${code}_${response.status}`);
  const body: unknown = await response.json();
  if (!is(body)) throw new Error(`${code}_SHAPE`);
  return body;
}

function withSearch(path: string, entries: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) if (value !== undefined && value !== "") search.set(key, value);
  return search.size === 0 ? path : `${path}?${search.toString()}`;
}

/** The Stock Overview's tiles (#760): Direction, the Administrateur and Finance. */
export function stockSummaryQueryOptions(workspaceSlug: string | undefined) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "summary"],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => getJson(token, "/v1/stock/summary", isStockSummary, "STOCK_SUMMARY", signal, fetch)),
  });
}

export function useStockSummary(enabled = true) {
  const session = useActiveSession();
  const options = stockSummaryQueryOptions(session?.workspaceSlug);
  return useQuery({ ...options, enabled: options.enabled !== false && enabled });
}

export interface StockLevelsParams {
  includeInactive?: boolean;
  only?: StockLevelFilter;
}

/** The Parts tab's filter, as its address names it. */
export type PartsShown = "active" | "all" | "negative";

/** What the Parts tab's filter asks the levels read for; the screen and its loader share it. */
export function stockLevelsParams(shown: PartsShown | undefined): StockLevelsParams {
  if (shown === "all") return { includeInactive: true };
  if (shown === "negative") return { only: "negative" };
  return {};
}

export function fetchStockLevels(
  token: string,
  params: StockLevelsParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockLevelListResponse> {
  const url = withSearch("/v1/stock/levels", {
    includeInactive: params.includeInactive === true ? "true" : undefined,
    only: params.only,
    cursor: params.cursor,
  });
  return getJson(token, url, isStockLevelList, "STOCK_LEVELS", signal, fetchImpl);
}

/** The Parts tab: every part with its quantity, and its value for the roles that read it; keyset paged. */
export function stockLevelsQueryOptions(workspaceSlug: string | undefined, params: StockLevelsParams) {
  return listQueryOptions([...stockQueryKey(workspaceSlug), "levels", params], workspaceSlug, params, fetchStockLevels);
}

export function useStockLevels(params: StockLevelsParams = {}) {
  const session = useActiveSession();
  return useInfiniteQuery(stockLevelsQueryOptions(session?.workspaceSlug, params));
}

export interface StockLedgerParams {
  kind?: StockMovementKind;
  itemId?: string;
}

export function fetchStockLedger(
  token: string,
  params: StockLedgerParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockLedgerResponse> {
  const url = withSearch("/v1/stock/movements", { kind: params.kind, itemId: params.itemId, cursor: params.cursor });
  return getJson(token, url, isStockLedger, "STOCK_LEDGER", signal, fetchImpl);
}

/** The Movements tab: every movement of the store, newest first, keyset paged. */
export function stockLedgerQueryOptions(workspaceSlug: string | undefined, params: StockLedgerParams) {
  return listQueryOptions([...stockQueryKey(workspaceSlug), "ledger", params], workspaceSlug, params, fetchStockLedger);
}

export function useStockLedger(params: StockLedgerParams = {}) {
  const session = useActiveSession();
  return useInfiniteQuery(stockLedgerQueryOptions(session?.workspaceSlug, params));
}
