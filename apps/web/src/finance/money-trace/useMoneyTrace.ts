import { queryOptions, useQuery } from "@tanstack/react-query";
import type { FinanceTraceResponse, TraceFigure } from "@routiq/contracts";
import { useActiveSession } from "../../auth/store.js";
import { authed } from "../../lib/list-query.js";
import { useBranchScopedParams } from "../../shell/branch-scope.js";

/** One figure a page shows, named the way the server computes it. */
export interface MoneyFigure {
  of: TraceFigure;
  /** The page's own window, both days included. */
  from: string;
  to: string;
  /** An accounting month's figure: the entries posted in it, whatever their date. */
  periodCode?: string | undefined;
  /** The branch the entries are filed under; the shell's when left out. */
  branchId?: string | undefined;
  /** The vehicles' own branch, as Profit by branch groups them. */
  vehicleBranchId?: string | undefined;
  /** One vehicle, or `NONE`: the money recorded on no vehicle. */
  assetId?: string | undefined;
  category?: string | undefined;
  /** The categories a page listed by name; the figure is everything else. */
  exceptCategories?: readonly string[] | undefined;
  /** Opens by vehicle, with the company costs, instead of by revenue and expenses. */
  by?: "VEHICLE" | undefined;
  /** How many entries the last level lists before "Show all". */
  limit?: number | undefined;
}

/** The figure as its query string, in one order, so equal figures share one cached answer. */
export function traceSearch(figure: MoneyFigure): string {
  const { exceptCategories, limit, ...rest } = figure;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(rest).sort(([a], [b]) => a.localeCompare(b))) {
    if (value !== undefined) search.set(key, value);
  }
  if (exceptCategories !== undefined && exceptCategories.length > 0) {
    search.set("exceptCategories", [...exceptCategories].sort().join(","));
  }
  if (limit !== undefined) search.set("limit", String(limit));
  return search.toString();
}

export async function fetchMoneyTrace(
  token: string,
  search: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<FinanceTraceResponse> {
  const response = await fetchImpl(`/v1/finance/trace?${search}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`FINANCE_TRACE_${response.status}`);
  const body: unknown = await response.json();
  if (!isMoneyTrace(body)) throw new Error("FINANCE_TRACE_SHAPE");
  return body;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Structural, like every read here: the server's schema already holds the details. */
export function isMoneyTrace(value: unknown): value is FinanceTraceResponse {
  if (!isRecord(value) || !isRecord(value["notCounted"])) return false;
  const waiting = value["notCounted"]["waiting"];
  return (
    typeof value["currency"] === "string" &&
    typeof value["of"] === "string" &&
    typeof value["from"] === "string" &&
    typeof value["to"] === "string" &&
    typeof value["amountMinor"] === "number" &&
    typeof value["entryCount"] === "number" &&
    Array.isArray(value["parts"]) &&
    value["parts"].every((part) => isRecord(part) && typeof part["kind"] === "string" && typeof part["amountMinor"] === "number") &&
    isRecord(waiting) &&
    typeof waiting["count"] === "number" &&
    typeof waiting["amountMinor"] === "number" &&
    typeof waiting["revenueMinor"] === "number" &&
    typeof waiting["expenseMinor"] === "number" &&
    Array.isArray(waiting["entries"])
  );
}

/** Under the `finance` key, so approving or cancelling an entry refreshes an open sum. */
export function moneyTraceQueryOptions(workspaceSlug: string | undefined, search: string) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "finance", "trace", search],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchMoneyTrace(token, search, signal)),
  });
}

/** One level of the sum behind a figure (`GET /v1/finance/trace`). */
export function useMoneyTrace(figure: MoneyFigure) {
  const session = useActiveSession();
  const { branchId, ...rest } = figure;
  const scoped = useBranchScopedParams(branchId === undefined ? {} : { branchId });
  return useQuery(moneyTraceQueryOptions(session?.workspaceSlug, traceSearch({ ...rest, ...scoped })));
}
