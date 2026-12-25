import type { DashboardLayoutResponse } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { dashboardLayouts } from "../db/schema.js";
import { defineRead, LEDGER_GATE } from "./define-read.js";

/** `GET /v1/dashboards/layout` (#883): the caller's own arrangement, so no branch narrows it. */
export function registerDashboardLayoutReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/dashboards/layout", ...LEDGER_GATE, branchScope: "workspace" },
    async ({ auth, read }): Promise<DashboardLayoutResponse> =>
      read(async (tx) => {
        const [row] = await tx
          .select({ cards: dashboardLayouts.cards, version: dashboardLayouts.rowVersion })
          .from(dashboardLayouts)
          .where(
            and(
              eq(dashboardLayouts.workspaceId, auth.workspaceId),
              eq(dashboardLayouts.ownerPrincipalId, auth.principalId),
            ),
          );
        return row ?? { cards: null, version: 0 };
      }),
  );
}
