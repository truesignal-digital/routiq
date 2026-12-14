import type { ModuleCode, Role } from "@routiq/contracts";
import { showsDashboardOverview } from "./cards.js";

/**
 * The Dashboard's widgets (#770): each is one card of the Overview, drawn by
 * `screens/FinanceDashboard.tsx` from the reads it already makes. A dashboard
 * is data, rows of widgets with their widths, never a screen of its own.
 */
export const DASHBOARD_WIDGETS = ["summary", "why", "todo", "vehicles", "months", "branches", "comingUp"] as const;
export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number];

/**
 * How a row shares a wide screen between its widgets, from the design page
 * (dashboards.html): one alone, a lead and a side (`.grid2`, 1.35 : 1), two
 * halves, or three thirds. A phone stacks them.
 */
export const ROW_LAYOUTS = { full: 1, lead: 2, halves: 2, thirds: 3 } as const;
export type RowLayout = keyof typeof ROW_LAYOUTS;

export interface DashboardWidgetPlacement {
  widget: DashboardWidget;
  /** On a phone people act first: this widget comes first in its row. */
  phoneFirst?: true;
}

/** One row of widgets; its layout names as many widgets as it holds. */
export interface DashboardRow {
  layout: RowLayout;
  widgets: readonly DashboardWidgetPlacement[];
}

/** The ready-made dashboards, Company first: it is the Overview as it was before #770. */
export const READY_DASHBOARDS = ["company", "money", "fleet"] as const;
export type ReadyDashboardKey = (typeof READY_DASHBOARDS)[number];

export interface DashboardLayout {
  key: ReadyDashboardKey;
  rows: readonly DashboardRow[];
}

export const READY_DASHBOARD_LAYOUTS: Record<ReadyDashboardKey, readonly DashboardRow[]> = {
  company: [
    { layout: "full", widgets: [{ widget: "summary" }] },
    { layout: "lead", widgets: [{ widget: "why" }, { widget: "todo", phoneFirst: true }] },
    { layout: "full", widgets: [{ widget: "vehicles" }] },
    { layout: "thirds", widgets: [{ widget: "months" }, { widget: "branches" }, { widget: "comingUp" }] },
  ],
  money: [
    { layout: "full", widgets: [{ widget: "summary" }] },
    { layout: "lead", widgets: [{ widget: "why" }, { widget: "months" }] },
    { layout: "lead", widgets: [{ widget: "vehicles" }, { widget: "branches" }] },
  ],
  fleet: [
    { layout: "lead", widgets: [{ widget: "todo" }, { widget: "comingUp" }] },
    { layout: "full", widgets: [{ widget: "vehicles" }] },
  ],
};

/** The layout a row takes when the viewer may see only some of its widgets. */
function layoutFor(row: DashboardRow, count: number): RowLayout {
  if (count === ROW_LAYOUTS[row.layout]) return row.layout;
  return count === 1 ? "full" : "halves";
}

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

/**
 * The ready-made dashboards this viewer gets, each holding only the widgets
 * they may see. A row that loses a widget shares the screen among the rest;
 * a dashboard left with no widget is not offered.
 */
export function dashboardsFor(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): DashboardLayout[] {
  return READY_DASHBOARDS.flatMap((key) => {
    const rows = READY_DASHBOARD_LAYOUTS[key].flatMap((row): DashboardRow[] => {
      const widgets = row.widgets.filter((placement) => widgetVisible(placement.widget, role, enabledModules));
      return widgets.length === 0 ? [] : [{ layout: layoutFor(row, widgets.length), widgets }];
    });
    return rows.length === 0 ? [] : [{ key, rows }];
  });
}

/** The dashboard the address names, or the first one offered when it names none or one this viewer lacks. */
export function chosenDashboard(
  offered: readonly DashboardLayout[],
  param: DashboardParam | undefined,
): DashboardLayout | undefined {
  const wanted: ReadyDashboardKey = param ?? "company";
  return offered.find((layout) => layout.key === wanted) ?? offered[0];
}

/** The address spells every dashboard but Company, which is no parameter at all. */
export const DASHBOARD_PARAMS = ["money", "fleet"] as const satisfies readonly ReadyDashboardKey[];
export type DashboardParam = (typeof DASHBOARD_PARAMS)[number];

export function dashboardParam(key: ReadyDashboardKey): DashboardParam | undefined {
  return key === "company" ? undefined : key;
}
