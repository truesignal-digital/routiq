import { queryOptions, useQuery } from "@tanstack/react-query";
import { useActiveSession } from "../auth/store.js";
import { authed } from "../lib/list-query.js";
import type { FinancialEntryDetail } from "@routiq/contracts";

export async function fetchFinanceEntry(
  entryId: string,
  token: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<FinancialEntryDetail> {
  const response = await fetchImpl(`/v1/finance/entries/${encodeURIComponent(entryId)}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`ENTRY_${response.status}`);
  return (await response.json()) as FinancialEntryDetail;
}

export function entryQueryOptions(workspaceSlug: string | undefined, entryId: string | undefined) {
  return queryOptions<FinancialEntryDetail>({
    queryKey: ["ws", workspaceSlug, "finance", "entry", entryId],
    enabled: workspaceSlug !== undefined && entryId !== undefined,
    queryFn: authed((token, signal) => fetchFinanceEntry(entryId!, token, signal)),
  });
}

export function useEntry(entryId: string | undefined) {
  return useQuery(entryQueryOptions(useActiveSession()?.workspaceSlug, entryId));
}
