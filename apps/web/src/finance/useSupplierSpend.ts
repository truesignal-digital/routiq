import { queryOptions, useQuery } from "@tanstack/react-query";
import type { SupplierSpendResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed } from "../lib/list-query.js";

export async function fetchSupplierSpend(
  token: string,
  month: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<SupplierSpendResponse> {
  const url = new URL("/v1/finance/supplier-spend", window.location.origin);
  url.searchParams.set("month", month);
  const response = await fetchImpl(url.pathname + url.search, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`SUPPLIER_SPEND_${response.status}`);
  const body: unknown = await response.json();
  if (!isSupplierSpend(body)) throw new Error("SUPPLIER_SPEND_SHAPE");
  return body;
}

export function isSupplierSpend(value: unknown): value is SupplierSpendResponse {
  if (typeof value !== "object" || value === null) return false;
  const report = value as Partial<Record<keyof SupplierSpendResponse, unknown>>;
  return (
    typeof report.month === "string" &&
    typeof report.currency === "string" &&
    typeof report.totalMinor === "number" &&
    Array.isArray(report.rows) &&
    report.rows.every(
      (row: unknown) =>
        typeof row === "object" &&
        row !== null &&
        typeof (row as { amountMinor?: unknown }).amountMinor === "number" &&
        typeof (row as { entryCount?: unknown }).entryCount === "number" &&
        "supplier" in row,
    )
  );
}

/**
 * Spend per supplier for one month (#754). Not branch-scoped: the server
 * reads inside the caller's own branch and money scope. Under the `finance`
 * key, so every entry decision refreshes it.
 */
export function useSupplierSpend(month: string) {
  const session = useActiveSession();
  return useQuery(supplierSpendQueryOptions(session?.workspaceSlug, month));
}

export function supplierSpendQueryOptions(workspaceSlug: string | undefined, month: string) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "finance", "supplier-spend", month],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchSupplierSpend(token, month, signal)),
  });
}
