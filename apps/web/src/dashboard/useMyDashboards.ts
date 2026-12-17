import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { DASHBOARD_WIDGETS, ROW_LAYOUTS, type MyDashboard, type MyDashboardsResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed } from "../lib/list-query.js";

const WIDGETS: ReadonlySet<string> = new Set(DASHBOARD_WIDGETS);
const LAYOUTS: ReadonlySet<string> = new Set(Object.keys(ROW_LAYOUTS));

function isRow(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row["layout"] === "string" &&
    LAYOUTS.has(row["layout"]) &&
    Array.isArray(row["widgets"]) &&
    row["widgets"].every((widget) => typeof widget === "string" && WIDGETS.has(widget))
  );
}

function isMyDashboard(value: unknown): value is MyDashboard {
  if (typeof value !== "object" || value === null) return false;
  const body = value as Record<string, unknown>;
  return (
    typeof body["id"] === "string" &&
    typeof body["name"] === "string" &&
    typeof body["version"] === "number" &&
    Array.isArray(body["rows"]) &&
    body["rows"].every(isRow)
  );
}

/** Structural, like every read here; a widget this web build does not know fails the shape. */
export function isMyDashboardsResponse(value: unknown): value is MyDashboardsResponse {
  if (typeof value !== "object" || value === null) return false;
  const dashboards = (value as Record<string, unknown>)["dashboards"];
  return Array.isArray(dashboards) && dashboards.every(isMyDashboard);
}

export async function fetchMyDashboards(
  token: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<MyDashboardsResponse> {
  const response = await fetchImpl("/v1/dashboards/mine", {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`MY_DASHBOARDS_${response.status}`);
  const body: unknown = await response.json();
  if (!isMyDashboardsResponse(body)) throw new Error("MY_DASHBOARDS_SHAPE");
  return body;
}

export function myDashboardsQueryOptions(workspaceSlug: string | undefined) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "dashboards", "mine"],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchMyDashboards(token, signal)),
  });
}

/**
 * The viewer's own dashboards (#770 slice 2), stored on their account so
 * every device offers them. The Overview's ledger readers only.
 */
export function useMyDashboards(enabled = true) {
  const session = useActiveSession();
  return useQuery({ ...myDashboardsQueryOptions(session?.workspaceSlug), enabled: enabled && session !== undefined });
}

/** After a save or a removal: the switcher reads the list again. */
export function useInvalidateMyDashboards() {
  const queryClient = useQueryClient();
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  return () => queryClient.invalidateQueries({ queryKey: myDashboardsQueryOptions(workspaceSlug).queryKey });
}
