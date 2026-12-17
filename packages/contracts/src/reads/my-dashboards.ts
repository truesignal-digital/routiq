import { z } from "zod";
import { dashboardName, dashboardRows } from "../dashboards.js";

/**
 * `GET /v1/dashboards/mine` (#770): the caller's own dashboards, oldest first,
 * for the Dashboard's switcher. Removed ones are left out.
 */
export const myDashboard = z.object({
  id: z.uuid(),
  name: dashboardName,
  rows: dashboardRows,
  /** The envelope's `expectedVersion` for saving or removing it. */
  version: z.number().int().positive(),
});

export const myDashboardsResponse = /* @__PURE__ */ (() =>
  z.object({
    dashboards: z.array(myDashboard),
  }))();

export type MyDashboard = z.infer<typeof myDashboard>;
export type MyDashboardsResponse = z.infer<typeof myDashboardsResponse>;
