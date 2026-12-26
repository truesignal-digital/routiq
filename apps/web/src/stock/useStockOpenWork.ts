import { queryOptions, useQuery } from "@tanstack/react-query";
import type { StockOpenWorkResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed } from "../lib/list-query.js";
import { useBranchScopedParams, type BranchScopedParams } from "../shell/branch-scope.js";
import { getJson, withSearch } from "./stock-read.js";
import { stockQueryKey } from "./useInventoryItems.js";

export function isStockOpenWork(value: unknown): value is StockOpenWorkResponse {
  if (typeof value !== "object" || value === null) return false;
  const { asOf, kinds, complete, items } = value as Record<string, unknown>;
  return typeof asOf === "string" && Array.isArray(kinds) && typeof complete === "boolean" && Array.isArray(items);
}

/** The counts, purchase orders and transfers that wait for someone, the viewer's own first. */
export function stockOpenWorkQueryOptions(workspaceSlug: string | undefined, params: BranchScopedParams) {
  return queryOptions({
    queryKey: [...stockQueryKey(workspaceSlug), "open-work", params],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, withSearch("/v1/stock/open-work", { branchId: params.branchId }), isStockOpenWork, "STOCK_OPEN_WORK", signal, fetch),
    ),
  });
}

export function useStockOpenWork() {
  const session = useActiveSession();
  return useQuery(stockOpenWorkQueryOptions(session?.workspaceSlug, useBranchScopedParams({})));
}
