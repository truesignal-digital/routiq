import { z } from "zod";

/**
 * The Dashboard's widgets and row layouts (#770), shared by the web, which
 * draws them, and the API, which stores the dashboards people build from them.
 * Each widget is one card of the Overview, drawn from the reads it already
 * makes; a widget's own gate decides who sees it.
 */
export const DASHBOARD_WIDGETS = ["summary", "why", "todo", "vehicles", "months", "branches", "comingUp"] as const;
export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number];

/**
 * How a row shares a wide screen between its widgets (dashboards.html): one
 * alone, a lead and a side (`.grid2`, 1.35 : 1), two halves, or three thirds.
 * The number is how many widgets the layout holds. A phone stacks them.
 */
export const ROW_LAYOUTS = { full: 1, lead: 2, halves: 2, thirds: 3 } as const;
export type RowLayout = keyof typeof ROW_LAYOUTS;
const ROW_LAYOUT_NAMES = Object.keys(ROW_LAYOUTS) as [RowLayout, ...RowLayout[]];

/** Rows a person's dashboard may hold: every widget alone, with room to spare. */
export const MAX_DASHBOARD_ROWS = 12;
export const DASHBOARD_NAME_MAX = 40;

/** One row: its layout and, in order, the widgets it holds, as many as the layout has columns. */
export const dashboardRow = z
  .strictObject({
    layout: z.enum(ROW_LAYOUT_NAMES),
    widgets: z.array(z.enum(DASHBOARD_WIDGETS)).min(1).max(3),
  })
  .refine((row) => row.widgets.length === ROW_LAYOUTS[row.layout], {
    message: "A row holds as many widgets as its layout has columns",
    path: ["widgets"],
  });
export type DashboardRowData = z.infer<typeof dashboardRow>;

/** A dashboard's rows: at least one, each widget at most once. */
export const dashboardRows = z
  .array(dashboardRow)
  .min(1)
  .max(MAX_DASHBOARD_ROWS)
  .refine(
    (rows) => {
      const widgets = rows.flatMap((row) => row.widgets);
      return new Set(widgets).size === widgets.length;
    },
    { message: "A widget appears at most once on a dashboard" },
  );

export const dashboardName = z.string().trim().min(1).max(DASHBOARD_NAME_MAX);
