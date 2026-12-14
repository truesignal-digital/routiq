import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * A person removes one of their own dashboards (#770), at the version they
 * last saw. The ready-made dashboards stay; only one's own can go.
 */
export const removeMyDashboardPayload = z.strictObject({
  dashboardId: z.uuid(),
});

// Only the API and tests use the whole command; the pure mark lets the web build drop it.
export const removeMyDashboardCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("remove-my-dashboard"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: removeMyDashboardPayload,
  }))();

export type RemoveMyDashboardPayload = z.infer<typeof removeMyDashboardPayload>;
export type RemoveMyDashboardCommand = z.infer<typeof removeMyDashboardCommand>;
