import type { OverviewRangeParam } from "../overview/range-params.js";
import type { DashboardParam } from "./widgets.js";

/** The Dashboard's tabs, Overview first (dashboards.html#rule). */
export const DASHBOARD_TABS = ["overview", "todo", "vehicles", "branches"] as const;
export type DashboardTab = (typeof DASHBOARD_TABS)[number];

export const DASHBOARD_TAB_PATH = {
  overview: "/",
  todo: "/to-do",
  vehicles: "/profit-by-vehicle",
  branches: "/profit-by-branch",
} as const satisfies Record<DashboardTab, string>;

/** Which tab the address is on; anything else under Home is the Overview. */
export function activeDashboardTab(pathname: string): DashboardTab {
  const found = DASHBOARD_TABS.find((tab) => tab !== "overview" && pathname.startsWith(DASHBOARD_TAB_PATH[tab]));
  return found ?? "overview";
}

/**
 * The range the money tabs share, kept when moving between tabs. To do
 * ignores it (it counts the whole Branch Scope, today) but keeps it in its
 * address, so coming back from To do lands on the same range. The Overview's
 * chosen dashboard (#770) rides along the same way.
 */
export function dashboardTabSearch(
  range: OverviewRangeParam | undefined,
  dashboard?: DashboardParam | undefined,
): { range?: OverviewRangeParam; dashboard?: DashboardParam } {
  return {
    ...(range === undefined ? {} : { range }),
    ...(dashboard === undefined ? {} : { dashboard }),
  };
}
