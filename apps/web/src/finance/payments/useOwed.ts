import { queryOptions, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OwedDetailResponse, OwedKind, OwedResponse, PaymentListResponse, SettlementPeopleResponse } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";
import { authed, listQueryOptions } from "@/lib/list-query.js";
import { retryUnlessNotFound } from "@/lib/query-retry.js";
import { useMoneyRefresh } from "@/lib/useMoneyRefresh.js";
import { useBranchScopedParams, type BranchScopedParams } from "@/shell/branch-scope.js";

async function getJson<T>(
  token: string,
  path: string,
  isShape: (value: unknown) => value is T,
  code: string,
  signal: AbortSignal | undefined,
  fetchImpl: typeof fetch,
): Promise<T> {
  const response = await fetchImpl(path, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`${code}_${response.status}`);
  const body: unknown = await response.json();
  if (!isShape(body)) throw new Error(`${code}_SHAPE`);
  return body;
}

export function isOwedList(value: unknown): value is OwedResponse {
  if (typeof value !== "object" || value === null) return false;
  const { items, totals } = value as Record<string, unknown>;
  return Array.isArray(items) && Array.isArray(totals) && "nextCursor" in value;
}

export function isOwedDetail(value: unknown): value is OwedDetailResponse {
  if (typeof value !== "object" || value === null) return false;
  const { settlementId, party, payments } = value as Record<string, unknown>;
  return typeof settlementId === "string" && typeof party === "object" && party !== null && Array.isArray(payments);
}

function isSettlementPeople(value: unknown): value is SettlementPeopleResponse {
  if (typeof value !== "object" || value === null) return false;
  const { me, people } = value as Record<string, unknown>;
  return typeof me === "object" && me !== null && Array.isArray(people);
}

export interface OwedParams extends BranchScopedParams {
  kind?: OwedKind | undefined;
  q?: string | undefined;
}

export async function fetchOwed(
  token: string,
  params: OwedParams & { cursor?: string },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<OwedResponse> {
  const query = new URLSearchParams();
  for (const key of ["kind", "q", "branchId", "cursor"] as const) {
    const value = params[key];
    if (value) query.set(key, value);
  }
  const search = query.toString();
  return getJson(token, `/v1/finance/owed${search === "" ? "" : `?${search}`}`, isOwedList, "OWED", signal, fetchImpl);
}

/** What is still owed in the viewer's branches, oldest first, keyset paged. */
export function owedQueryOptions(workspaceSlug: string | undefined, params: OwedParams) {
  return listQueryOptions(
    ["ws", workspaceSlug, "finance", "owed", params.kind ?? "ALL", params.q ?? "", params.branchId ?? "ALL"],
    workspaceSlug,
    params,
    fetchOwed,
  );
}

export function useOwed(params: OwedParams) {
  const session = useActiveSession();
  return useInfiniteQuery(owedQueryOptions(session?.workspaceSlug, useBranchScopedParams(params)));
}

export interface PaymentsParams extends BranchScopedParams {
  /** A name, a vehicle's code, a repair or a payment's reference. */
  search?: string | undefined;
}

function isPaymentList(value: unknown): value is PaymentListResponse {
  if (typeof value !== "object" || value === null) return false;
  return Array.isArray((value as { items?: unknown }).items) && "nextCursor" in value;
}

function fetchPayments(
  token: string,
  params: PaymentsParams & { cursor?: string },
  signal?: AbortSignal,
): Promise<PaymentListResponse> {
  const query = new URLSearchParams();
  for (const key of ["search", "branchId", "cursor"] as const) {
    const value = params[key];
    if (value) query.set(key, value);
  }
  const search = query.toString();
  return getJson(token, `/v1/finance/payments${search === "" ? "" : `?${search}`}`, isPaymentList, "PAYMENTS", signal, fetch);
}

/** Every payment on what is or was owed in the viewer's branches, the last recorded first, keyset paged. */
export function usePayments(callerParams: PaymentsParams) {
  const slug = useActiveSession()?.workspaceSlug;
  const params = useBranchScopedParams(callerParams);
  return useInfiniteQuery(
    listQueryOptions(
      ["ws", slug, "finance", "payments", params.search ?? "", params.branchId ?? "ALL"],
      slug,
      params,
      fetchPayments,
    ),
  );
}

/** One answer and its payments, paid in full or not. */
export function owedDetailQueryOptions(workspaceSlug: string | undefined, settlementId: string | undefined) {
  return queryOptions<OwedDetailResponse>({
    queryKey: ["ws", workspaceSlug, "finance", "owed-detail", settlementId],
    enabled: workspaceSlug !== undefined && settlementId !== undefined,
    retry: retryUnlessNotFound,
    // A payment is confirmed against this amount: never the one left from an earlier look.
    staleTime: 0,
    queryFn: authed((token, signal) =>
      getJson(token, `/v1/finance/owed/${encodeURIComponent(settlementId!)}`, isOwedDetail, "OWED_DETAIL", signal, fetch),
    ),
  });
}

export function useOwedDetail(settlementId: string | undefined) {
  const session = useActiveSession();
  return useQuery(owedDetailQueryOptions(session?.workspaceSlug, settlementId));
}

/** Who may have paid with their own money, for those who may name somebody else. */
export function useSettlementPeople(enabled: boolean) {
  const slug = useActiveSession()?.workspaceSlug;
  return useQuery({
    queryKey: ["ws", slug, "finance", "settlement-people"],
    enabled: enabled && slug !== undefined,
    queryFn: authed((token, signal) =>
      getJson(token, "/v1/finance/settlement-people", isSettlementPeople, "SETTLEMENT_PEOPLE", signal, fetch),
    ),
  });
}

/** A payment changes what the expense and its repair say about it, so the repair's reads go too. */
export function usePaymentRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  const slug = useActiveSession()?.workspaceSlug;
  const refreshMoney = useMoneyRefresh();
  return async () => {
    await Promise.all([
      refreshMoney(),
      queryClient.invalidateQueries({ queryKey: ["ws", slug, "maintenance"] }),
    ]);
  };
}
