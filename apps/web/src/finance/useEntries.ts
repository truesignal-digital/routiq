import { useInfiniteQuery } from "@tanstack/react-query";
import { useActiveSession } from "../auth/store.js";
import { listQueryOptions } from "../lib/list-query.js";
import { useBranchScopedParams } from "../shell/branch-scope.js";
import type { FinancialEntryListResponse } from "@routiq/contracts";

export async function fetchFinanceEntries(
  token: string,
  params?: {
    status?: string;
    direction?: string;
    periodCode?: string;
    economicFrom?: string;
    economicTo?: string;
    evidence?: string;
    assetId?: string;
    vehicle?: string;
    search?: string;
    branchId?: string;
    supplier?: string;
    category?: string;
    recordedBy?: string;
    refused?: string;
    view?: string;
    sort?: string;
    cursor?: string;
  },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<FinancialEntryListResponse> {
  const url = new URL("/v1/finance/entries", window.location.origin);
  if (params?.status) url.searchParams.append("status", params.status);
  if (params?.direction) url.searchParams.append("direction", params.direction);
  if (params?.periodCode) url.searchParams.append("periodCode", params.periodCode);
  if (params?.economicFrom) url.searchParams.append("economicFrom", params.economicFrom);
  if (params?.economicTo) url.searchParams.append("economicTo", params.economicTo);
  if (params?.evidence) url.searchParams.append("evidence", params.evidence);
  if (params?.assetId) url.searchParams.append("assetId", params.assetId);
  if (params?.vehicle) url.searchParams.append("vehicle", params.vehicle);
  if (params?.search) url.searchParams.append("search", params.search);
  if (params?.branchId) url.searchParams.append("branchId", params.branchId);
  if (params?.supplier) url.searchParams.append("supplier", params.supplier);
  if (params?.category) url.searchParams.append("category", params.category);
  if (params?.recordedBy) url.searchParams.append("recordedBy", params.recordedBy);
  if (params?.refused) url.searchParams.append("refused", params.refused);
  if (params?.view) url.searchParams.append("view", params.view);
  if (params?.sort) url.searchParams.append("sort", params.sort);
  if (params?.cursor) url.searchParams.append("cursor", params.cursor);

  const response = await fetchImpl(url.pathname + url.search, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`ENTRIES_${response.status}`);
  return (await response.json()) as FinancialEntryListResponse;
}

export interface UseEntriesParams {
  status?: string;
  direction?: string;
  periodCode?: string;
  /** The first and last day an entry may be dated, both counted, either alone. */
  economicFrom?: string;
  economicTo?: string;
  /** `MISSING`: entries still waiting for paperwork. */
  evidence?: string;
  assetId?: string;
  /** `NONE`: only entries with no line on any vehicle. */
  vehicle?: "NONE";
  /** Part of what it was for, who was paid, or its number. */
  search?: string;
  branchId?: string;
  /** A supplier's id, or `NONE` for entries naming no supplier (ADR-0016). */
  supplier?: string;
  /** A category's code: the entries behind one reason on the Dashboard. */
  category?: string;
  /** `ME`: only what the reader recorded. */
  recordedBy?: string;
  /** `OPEN`: refused lately, and not recorded again since. */
  refused?: string;
  /** `books` lists every signed row; the default is one line per event (#427). */
  view?: "events" | "books";
  /** `field:asc|desc`; the cursor is keyed on it, so a change starts a new query. */
  sort?: string;
}

/** Branch-scoped: the shell's current agency narrows it (`branch-scope.ts`). */
export function useEntries(params: UseEntriesParams = {}, enabled = true) {
  const session = useActiveSession();
  const options = entriesQueryOptions(session?.workspaceSlug, useBranchScopedParams(params));
  return useInfiniteQuery({ ...options, enabled: enabled && session !== undefined });
}

/** `params` already carries the branch: `useBranchScopedParams` in a hook, `scopedParams` in a loader. */
export function entriesQueryOptions(workspaceSlug: string | undefined, params: UseEntriesParams) {
  return listQueryOptions(["ws", workspaceSlug, "finance", "entries", params], workspaceSlug, params, fetchFinanceEntries);
}
