import { z } from "zod";
import { placedCards } from "../dashboards.js";

/**
 * `GET /v1/dashboards/layout` (#883): how the caller arranged their Dashboard.
 * `cards` is null while they use the standard one, and `version` is 0 until
 * they first change it, which is what arrange-my-dashboard then expects.
 */
export const dashboardLayoutResponse = /* @__PURE__ */ (() =>
  z.object({
    cards: placedCards.nullable(),
    version: z.number().int().nonnegative(),
  }))();
export type DashboardLayoutResponse = z.infer<typeof dashboardLayoutResponse>;
