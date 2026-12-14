import type { ModuleCode, Role } from "@routiq/contracts";
import { showsDashboardOverview } from "./cards.js";

/**
 * The Dashboard's widgets (#770): each is one card of the Overview, drawn by
 * `screens/FinanceDashboard.tsx` from the reads it already makes. A dashboard
 * is data, rows of widgets with their widths, never a screen of its own.
 */
export const DASHBOARD_WIDGETS = ["summary", "why", "todo", "vehicles", "months", "branches", "comingUp"] as const;
export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number];

/** A widget's width out of 12 columns on a wide screen; a phone stacks them. */
export type WidgetSpan = 4 | 5 | 7 | 12;

export interface DashboardWidgetPlacement {
  widget: DashboardWidget;
  span: WidgetSpan;
  /** On a phone people act first: this widget comes first in its row. */
  phoneFirst?: true;
}

/** One row of widgets; the spans of a row add up to 12. */
export type DashboardRow = readonly DashboardWidgetPlacement[];

/** The ready-made dashboards, Company first: it is the Overview as it was before #770. */
export const READY_DASHBOARDS = ["company", "money", "fleet"] as const;
export type ReadyDashboardKey = (typeof READY_DASHBOARDS)[number];

export interface DashboardLayout {
  key: ReadyDashboardKey;
  rows: readonly DashboardRow[];
}

export const READY_DASHBOARD_LAYOUTS: Record<ReadyDashboardKey, readonly DashboardRow[]> = {
  company: [
    [{ widget: "summary", span: 12 }],
    [
      { widget: "why", span: 7 },
      { widget: "todo", span: 5, phoneFirst: true },
    ],
    [{ widget: "vehicles", span: 12 }],
    [
      { widget: "months", span: 4 },
      { widget: "branches", span: 4 },
      { widget: "comingUp", span: 4 },
    ],
  ],
  money: [
    [{ widget: "summary", span: 12 }],
    [
      { widget: "why", span: 7 },
      { widget: "months", span: 5 },
    ],
    [
      { widget: "vehicles", span: 7 },
      { widget: "branches", span: 5 },
    ],
  ],
  fleet: [
    [
      { widget: "todo", span: 7 },
      { widget: "comingUp", span: 5 },
    ],
    [{ widget: "vehicles", span: 12 }],
  ],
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

/**
 * The ready-made dashboards this viewer gets, each holding only the widgets
 * they may see. A row that loses a widget keeps the others at full width; a
 * dashboard left with no widget is not offered.
 */
export function dashboardsFor(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): DashboardLayout[] {
  return READY_DASHBOARDS.flatMap((key) => {
    const rows = READY_DASHBOARD_LAYOUTS[key]
      .map((row) => row.filter((placement) => widgetVisible(placement.widget, role, enabledModules)))
      .filter((row) => row.length > 0)
      .map((row): DashboardRow =>
        row.length === 1 && row[0] !== undefined ? [{ ...row[0], span: 12 }] : row,
      );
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
