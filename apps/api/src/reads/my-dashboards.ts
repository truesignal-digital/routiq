import type { MyDashboardsResponse } from "@routiq/contracts";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { dashboards } from "../db/schema.js";
import { defineRead, LEDGER_GATE } from "./define-read.js";

/**
 * `GET /v1/dashboards/mine` (#770): the caller's own dashboards, oldest first,
 * for the Dashboard's switcher on any device. The Overview's gate (the Money
 * module and its ledger readers); each person reads only their own, so no
 * branch narrows it.
 */
export function registerMyDashboardsReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/dashboards/mine", ...LEDGER_GATE, branchScope: "workspace" },
    async ({ auth, read }): Promise<MyDashboardsResponse> =>
      read(async (tx) => {
        const rows = await tx
          .select({ id: dashboards.id, name: dashboards.name, rows: dashboards.rows, version: dashboards.rowVersion })
          .from(dashboards)
          .where(
            and(
              eq(dashboards.workspaceId, auth.workspaceId),
              eq(dashboards.ownerPrincipalId, auth.principalId),
              isNull(dashboards.removedAt),
            ),
          )
          .orderBy(asc(dashboards.createdAt), asc(dashboards.id));
        return { dashboards: rows };
      }),
  );
}
