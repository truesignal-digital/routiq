import { getJson, withSearch } from "./stock-read.js";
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
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { stockQueryKey } from "./useInventoryItems.js";

export function isStockSummary(value: unknown): value is StockSummary {
  if (typeof value !== "object" || value === null) return false;
  const { asOf, storeValueMinor, negativeBalanceCount, inTransit, belowMinimum } = value as Record<string, unknown>;
  return (
    typeof asOf === "string" &&
    typeof storeValueMinor === "number" &&
    typeof negativeBalanceCount === "number" &&
    typeof inTransit === "object" &&
    inTransit !== null &&
    typeof belowMinimum === "object"
  );
}

export function isStockLevelList(value: unknown): value is StockLevelListResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items) &&
    "nextCursor" in value &&
    typeof (value as { valueShown?: unknown }).valueShown === "boolean" &&
    typeof (value as { minimumsChecked?: unknown }).minimumsChecked === "boolean"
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

/** The Stock Overview's tiles (#760): Direction, the Administrateur and Finance. */
export function stockSummaryQueryOptions(workspaceSlug: string | undefined, params: BranchScopedParams) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "summary", params],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, withSearch("/v1/stock/summary", { branchId: params.branchId }), isStockSummary, "STOCK_SUMMARY", signal, fetch),
    ),
  });
}

export function useStockSummary(enabled = true) {
  const session = useActiveSession();
  const options = stockSummaryQueryOptions(session?.workspaceSlug, useBranchScopedParams({}));
  return useQuery({ ...options, enabled: options.enabled !== false && enabled });
}

export interface StockLevelsParams extends BranchScopedParams {
  includeInactive?: boolean;
  only?: StockLevelFilter;
  /** The start of the name, or of any word in it. */
  q?: string;
}

/** The Parts tab's filter, as its address names it. */
export type PartsShown = "active" | "all" | "negative" | "low";

/** What the Parts tab's filter asks the levels read for; the screen and its loader share it. */
export function stockLevelsParams(shown: PartsShown | undefined, q?: string): StockLevelsParams {
  const named = q === undefined || q.trim() === "" ? {} : { q: q.trim() };
  if (shown === "all") return { ...named, includeInactive: true };
  if (shown === "negative") return { ...named, only: "negative" };
  if (shown === "low") return { ...named, only: "below_minimum" };
  return named;
}

export function fetchStockLevels(
  token: string,
  params: StockLevelsParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockLevelListResponse> {
  const url = withSearch("/v1/stock/levels", {
    q: params.q,
    includeInactive: params.includeInactive === true ? "true" : undefined,
    only: params.only,
    branchId: params.branchId,
    cursor: params.cursor,
  });
  return getJson(token, url, isStockLevelList, "STOCK_LEVELS", signal, fetchImpl);
}

/** The Parts tab: every part with its quantity, and its value for the roles that read it; keyset paged. */
export function stockLevelsQueryOptions(workspaceSlug: string | undefined, params: StockLevelsParams) {
  return listQueryOptions([...stockQueryKey(workspaceSlug), "levels", params], workspaceSlug, params, fetchStockLevels);
}

export function useStockLevels(params: StockLevelsParams = {}, enabled = true) {
  const session = useActiveSession();
  const options = stockLevelsQueryOptions(session?.workspaceSlug, useBranchScopedParams(params));
  return useInfiniteQuery({ ...options, enabled: options.enabled !== false && enabled });
}

export interface StockLedgerParams extends BranchScopedParams {
  kind?: StockMovementKind;
  itemId?: string;
  /** An item's name, or a movement's number. */
  search?: string | undefined;
}

export function fetchStockLedger(
  token: string,
  params: StockLedgerParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<StockLedgerResponse> {
  const url = withSearch("/v1/stock/movements", {
    kind: params.kind,
    itemId: params.itemId,
    search: params.search,
    branchId: params.branchId,
    cursor: params.cursor,
  });
  return getJson(token, url, isStockLedger, "STOCK_LEDGER", signal, fetchImpl);
}

/** The Movements tab: every movement of the store, newest first, keyset paged. */
export function stockLedgerQueryOptions(workspaceSlug: string | undefined, params: StockLedgerParams) {
  return listQueryOptions([...stockQueryKey(workspaceSlug), "ledger", params], workspaceSlug, params, fetchStockLedger);
}

export function useStockLedger(params: StockLedgerParams = {}) {
  const session = useActiveSession();
  return useInfiniteQuery(stockLedgerQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}
