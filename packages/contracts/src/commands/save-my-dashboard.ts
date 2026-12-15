import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { dashboardName, dashboardRows } from "../dashboards.js";

/**
 * A person saves one of their own dashboards (#770): its name and its rows of
 * widgets, as they arranged them. The id is the client's, so a new dashboard
 * is saved with `expectedVersion` 0 and an existing one with the version the
 * `GET /v1/dashboards/mine` read returned. The owner is the caller, read from
 * the session; the payload names nobody.
 */
export const saveMyDashboardPayload = z.strictObject({
  dashboardId: z.uuid(),
  name: dashboardName,
  rows: dashboardRows,
});

// Only the API and tests use the whole command; the pure mark lets the web build drop it.
export const saveMyDashboardCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("save-my-dashboard"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: saveMyDashboardPayload,
  }))();

export type SaveMyDashboardPayload = z.infer<typeof saveMyDashboardPayload>;
export type SaveMyDashboardCommand = z.infer<typeof saveMyDashboardCommand>;
