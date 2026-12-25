import { queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { authed, listQueryOptions } from "../lib/list-query.js";
import type {
  IssueListResponse,
  IssueStatus,
  MaintenanceInbox,
  MaintenanceSummary,
  WorkOrderDetail,
  WorkOrderListResponse,
  WorkOrderStatus,
} from "@routiq/contracts";
import { sessionStore, useActiveSession } from "../auth/store.js";
import { useBranchScopedParams } from "../shell/branch-scope.js";
import { maintenanceQueryKey } from "./query-key.js";

export { maintenanceQueryKey };

function buildUrl(path: string, params: object): string {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    url.searchParams.append(key, String(value));
  }
  return url.pathname + url.search;
}

export interface UseWorkOrdersParams {
  status?: WorkOrderStatus;
  /** Only the orders still open (submitted, approved, completion submitted). */
  open?: boolean;
  /** Only the orders waiting for a yes, before or after the work. */
  toApprove?: boolean;
  branchId?: string;
  assetId?: string;
  search?: string;
}

export async function fetchWorkOrders(
  token: string,
  params: UseWorkOrdersParams & { cursor?: string } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<WorkOrderListResponse> {
  const response = await fetchImpl(buildUrl("/v1/work-orders", params), {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`WORK_ORDERS_${response.status}`);
  return (await response.json()) as WorkOrderListResponse;
}

/** Branch-scoped: the shell's current agency narrows it (`branch-scope.ts`). */
export function useWorkOrders(callerParams: UseWorkOrdersParams = {}, { enabled = true }: { enabled?: boolean } = {}) {
  const session = useActiveSession();
  const options = workOrdersQueryOptions(session?.workspaceSlug, useBranchScopedParams(callerParams));
  return useInfiniteQuery({ ...options, enabled: enabled && options.enabled === true });
}

/** `params` already carries the branch: `useBranchScopedParams` in a hook, `scopedParams` in a loader. */
export function workOrdersQueryOptions(workspaceSlug: string | undefined, params: UseWorkOrdersParams) {
  return listQueryOptions([...maintenanceQueryKey(workspaceSlug), "work-orders", params], workspaceSlug, params, fetchWorkOrders);
}

export async function fetchWorkOrder(
  token: string,
  workOrderId: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<WorkOrderDetail> {
  const response = await fetchImpl(`/v1/work-orders/${workOrderId}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`WORK_ORDER_${response.status}`);
  return (await response.json()) as WorkOrderDetail;
}

/**
 * The chronologie and cost lines behind one row. Fetched when the sheet opens
 * rather than with the list: a queue of fifty work orders would otherwise carry
 * fifty timelines nobody asked for.
 */
export function useWorkOrder(workOrderId: string | undefined) {
  const session = useActiveSession();

  return useQuery<WorkOrderDetail>({
    queryKey: [
      ...maintenanceQueryKey(session?.workspaceSlug),
      "work-orders",
      "detail",
      workOrderId,
    ],
    enabled: session !== undefined && workOrderId !== undefined,
    queryFn: ({ signal }) => {
      const token = sessionStore.getToken();
      if (token === undefined) throw new Error("AUTH_REQUIRED");
      if (workOrderId === undefined) throw new Error("REFERENCE_NOT_FOUND");
      return fetchWorkOrder(token, workOrderId, signal);
    },
  });
}

export interface UseIssuesParams {
  branchId?: string;
  assetId?: string;
  safetyCritical?: boolean;
  status?: IssueStatus;
  unplanned?: boolean;
  /** Who is on it: the reader, or nobody. */
  taker?: "ME" | "NOBODY";
  /** Only what the reader reported. */
  reportedBy?: "ME";
  search?: string;
}

export async function fetchIssues(
  token: string,
  params: {
    branchId?: string;
    assetId?: string;
    safetyCritical?: string;
    status?: IssueStatus;
    unplanned?: boolean;
    taker?: "ME" | "NOBODY";
    reportedBy?: "ME";
    search?: string;
    cursor?: string;
  } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<IssueListResponse> {
  const response = await fetchImpl(buildUrl("/v1/issues", params), {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`ISSUES_${response.status}`);
  return (await response.json()) as IssueListResponse;
}

/** Branch-scoped, like the work-order queue: both resolve branch through the asset. */
export function useIssues(callerParams: UseIssuesParams = {}, { enabled = true }: { enabled?: boolean } = {}) {
  const session = useActiveSession();
  const options = issuesQueryOptions(session?.workspaceSlug, useBranchScopedParams(issueListParams(callerParams)));
  return useInfiniteQuery({ ...options, enabled: enabled && options.enabled === true });
}

/** The read takes `safetyCritical` as a string. */
export function issueListParams({ safetyCritical, ...rest }: UseIssuesParams): IssueQueryParams {
  return { ...rest, ...(safetyCritical === undefined ? {} : { safetyCritical: String(safetyCritical) }) };
}

type IssueQueryParams = Omit<UseIssuesParams, "safetyCritical"> & { safetyCritical?: string; branchId?: string };

/** `params` already carries the branch: `useBranchScopedParams` in a hook, `scopedParams` in a loader. */
export function issuesQueryOptions(workspaceSlug: string | undefined, params: IssueQueryParams) {
  return listQueryOptions([...maintenanceQueryKey(workspaceSlug), "issues", params], workspaceSlug, params, fetchIssues);
}

function isMaintenanceSummary(value: unknown): value is MaintenanceSummary {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const average = record["averageRepairDays"];
  return (
    [
      "openIssues",
      "unplannedIssues",
      "unplannedSafetyCritical",
      "grounded",
      "approvedWorkOrders",
      "openWorkOrders",
      "waitingApproval",
      "waitingCompletion",
      "repairsCounted",
      "repairWindowDays",
    ].every(
      (key) => typeof record[key] === "number",
    ) &&
    (average === null || typeof average === "number")
  );
}

export async function fetchMaintenanceSummary(
  token: string,
  params: { branchId?: string } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<MaintenanceSummary> {
  const response = await fetchImpl(buildUrl("/v1/maintenance/summary", params), {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`MAINTENANCE_SUMMARY_${response.status}`);
  const body: unknown = await response.json();
  if (!isMaintenanceSummary(body)) throw new Error("MAINTENANCE_SUMMARY_INVALID_RESPONSE");
  return body;
}

/**
 * The workshop's overview counts, from the server: a keyset page knows only
 * what it holds. Under the maintenance key, so every maintenance write that
 * refreshes the lists refreshes the tiles too.
 */
export function useMaintenanceSummary() {
  const session = useActiveSession();
  return useQuery(maintenanceSummaryQueryOptions(session?.workspaceSlug, useBranchScopedParams({})));
}

/** `params` already carries the branch: `useBranchScopedParams` in a hook, `scopedParams` in a loader. */
export function maintenanceSummaryQueryOptions(workspaceSlug: string | undefined, params: { branchId?: string }) {
  return queryOptions<MaintenanceSummary>({
    queryKey: [...maintenanceQueryKey(workspaceSlug), "summary", params],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchMaintenanceSummary(token, params, signal)),
  });
}

function isMaintenanceInbox(value: unknown): value is MaintenanceInbox {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["doneWindowDays"] === "number" &&
    Array.isArray(record["sections"]) &&
    record["sections"].every((section: unknown) => {
      if (typeof section !== "object" || section === null) return false;
      const { code, total, items } = section as Record<string, unknown>;
      return typeof code === "string" && typeof total === "number" && Array.isArray(items);
    })
  );
}

export async function fetchMaintenanceInbox(
  token: string,
  params: { branchId?: string } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<MaintenanceInbox> {
  const response = await fetchImpl(buildUrl("/v1/maintenance/inbox", params), {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`MAINTENANCE_INBOX_${response.status}`);
  const body: unknown = await response.json();
  if (!isMaintenanceInbox(body)) throw new Error("MAINTENANCE_INBOX_INVALID_RESPONSE");
  return body;
}

const INBOX_REFRESH_MS = 60_000;

/** `params` already carries the branch: `useBranchScopedParams` in a hook, `scopedParams` in a loader. */
export function maintenanceInboxQueryOptions(workspaceSlug: string | undefined, params: { branchId?: string }) {
  return queryOptions<MaintenanceInbox>({
    queryKey: [...maintenanceQueryKey(workspaceSlug), "inbox", params],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchMaintenanceInbox(token, params, signal)),
    refetchInterval: INBOX_REFRESH_MS,
    refetchOnWindowFocus: true,
  });
}

/** Every problem and repair in the workshop, by the step it is at. Asks again each minute: new ones arrive while it is open. */
export function useMaintenanceInbox() {
  const session = useActiveSession();
  return useQuery(maintenanceInboxQueryOptions(session?.workspaceSlug, useBranchScopedParams({})));
}
