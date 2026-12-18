import {
  DASHBOARD_WIDGETS,
  ROW_LAYOUTS,
  type DashboardRowData,
  type DashboardWidget,
  type ModuleCode,
  type MyDashboard,
  type Role,
  type RowLayout,
} from "@routiq/contracts";
import { showsDashboardOverview } from "./cards.js";

export { DASHBOARD_WIDGETS, ROW_LAYOUTS, type DashboardWidget, type RowLayout };

/*
 * The Dashboard's widgets (#770): each is one card of the Overview, drawn by
 * `screens/FinanceDashboard.tsx` from the reads it already makes. A dashboard
 * is data, rows of widgets with their widths, never a screen of its own. The
 * widget names and row layouts live in `@routiq/contracts` (dashboards.ts),
 * because the API stores the dashboards people build from them.
 */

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

/**
 * A dashboard the viewer may open: a ready-made one (its key is its name) or
 * one of their own (its key is its id, and it carries its name and version).
 */
export interface DashboardLayout {
  key: string;
  ready?: ReadyDashboardKey;
  mine?: { id: string; name: string; version: number };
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

/** A stored dashboard's rows as the Overview draws them: on a phone they stack in reading order. */
export function storedRows(rows: readonly DashboardRowData[]): DashboardRow[] {
  return rows.map((row) => ({ layout: row.layout, widgets: row.widgets.map((widget) => ({ widget })) }));
}

function visibleRows(
  rows: readonly DashboardRow[],
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): DashboardRow[] {
  return rows.flatMap((row): DashboardRow[] => {
    const widgets = row.widgets.filter((placement) => widgetVisible(placement.widget, role, enabledModules));
    return widgets.length === 0 ? [] : [{ layout: layoutFor(row, widgets.length), widgets }];
  });
}

/**
 * The dashboards this viewer gets: the ready-made ones, then their own (#770
 * slice 2), each holding only the widgets they may see. A row that loses a
 * widget shares the screen among the rest; a dashboard left with no widget is
 * not offered.
 */
export function dashboardsFor(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
  mine: readonly MyDashboard[] = [],
): DashboardLayout[] {
  const ready = READY_DASHBOARDS.flatMap((key): DashboardLayout[] => {
    const rows = visibleRows(READY_DASHBOARD_LAYOUTS[key], role, enabledModules);
    return rows.length === 0 ? [] : [{ key, ready: key, rows }];
  });
  if (ready.length === 0) return [];
  const own = mine.flatMap((dashboard): DashboardLayout[] => {
    const rows = visibleRows(storedRows(dashboard.rows), role, enabledModules);
    return rows.length === 0
      ? []
      : [{ key: dashboard.id, mine: { id: dashboard.id, name: dashboard.name, version: dashboard.version }, rows }];
  });
  return [...ready, ...own];
}

/** The dashboard the address names, or the first one offered when it names none or one this viewer lacks. */
export function chosenDashboard(
  offered: readonly DashboardLayout[],
  param: DashboardParam | undefined,
): DashboardLayout | undefined {
  const wanted = param ?? "company";
  return offered.find((layout) => layout.key === wanted) ?? offered[0];
}

/**
 * The address spells every dashboard but Company, which is no parameter at
 * all: a ready-made one by name, one of the viewer's own by its id.
 */
export const DASHBOARD_PARAMS = ["money", "fleet"] as const satisfies readonly ReadyDashboardKey[];
export type DashboardParam = (typeof DASHBOARD_PARAMS)[number] | (string & {});

export function dashboardParam(key: string): DashboardParam | undefined {
  return key === "company" ? undefined : key;
}
