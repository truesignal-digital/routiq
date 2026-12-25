import {
  DASHBOARD_WIDGETS,
  ROW_LAYOUTS,
  type DashboardRowData,
  type DashboardWidget,
  type ModuleCode,
  type Role,
  type RowLayout,
} from "@routiq/contracts";
import { showsDashboardOverview } from "./cards.js";

export { DASHBOARD_WIDGETS, ROW_LAYOUTS, type DashboardWidget, type RowLayout };

/*
 * The widgets of the dashboards people arranged (#770): each is one block,
 * drawn by `screens/FinanceDashboard.tsx` from the reads it already makes. A dashboard
 * is data, rows of widgets with their widths, never a screen of its own. The
 * widget names and row layouts live in `@routiq/contracts` (dashboards.ts),
 * because the API stores the dashboards people build from them.
 */

export interface DashboardWidgetPlacement {
  widget: DashboardWidget;
}

/** One row of widgets; its layout names as many widgets as it holds. */
export interface DashboardRow {
  layout: RowLayout;
  widgets: readonly DashboardWidgetPlacement[];
}

/** Each row layout's columns on a wide screen; on a phone every row is one column. */
export const ROW_CLASS: Record<RowLayout, string> = {
  full: "",
  lead: "lg:grid-cols-[1.35fr_1fr]",
  halves: "lg:grid-cols-2",
  thirds: "lg:grid-cols-3",
};

/**
 * role-config: who may see a widget. Every widget today is drawn from the
 * Overview's reads (money, To do, Coming up), so the Overview's own gate
 * decides; a widget from another read adds its module and role here. The
 * server still withholds what the viewer may not read.
 */
const WIDGET_GATES: Record<DashboardWidget, (role: Role | undefined, enabledModules: readonly ModuleCode[]) => boolean> = {
  summary: showsDashboardOverview,
  why: showsDashboardOverview,
  todo: showsDashboardOverview,
  vehicles: showsDashboardOverview,
  months: showsDashboardOverview,
  branches: showsDashboardOverview,
  comingUp: showsDashboardOverview,
};

export function widgetVisible(
  widget: DashboardWidget,
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  if (enabledModules === undefined) return false;
  return WIDGET_GATES[widget](role, enabledModules);
}

/** A stored dashboard's rows as the Overview draws them: on a phone they stack in reading order. */
export function storedRows(rows: readonly DashboardRowData[]): DashboardRow[] {
  return rows.map((row) => ({ layout: row.layout, widgets: row.widgets.map((widget) => ({ widget })) }));
}
