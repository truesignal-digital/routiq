import { isDeepStrictEqual } from "node:util";
import {
  LEDGER_READER_ROLES,
  removeMyDashboardPayload,
  saveMyDashboardPayload,
  type RemoveMyDashboardPayload,
  type SaveMyDashboardPayload,
} from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { dashboards } from "../db/schema.js";
import {
  appendAuditEvent,
  appendNoChangeAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
  type CommandContext,
  type Tx,
} from "./dispatcher.js";

/**
 * A person's own dashboards (#770). The Dashboard's Overview belongs to the
 * Money module and its ledger readers (dashboards.html, "Who sees what"), so
 * the commands do too. Each runs on the caller's own dashboards only: the
 * owner comes from the session, and someone else's dashboard is answered as
 * if it did not exist, so ids reveal nothing.
 */
const MY_DASHBOARD_GATE = {
  module: "FINANCE",
  allowedRoles: LEDGER_READER_ROLES,
  branchAuthorization: { kind: "workspace" },
} as const;

/** jsonb stores object keys in its own order, so compare values, not text. */
const sameRows = (a: unknown, b: unknown) => isDeepStrictEqual(a, b);

async function lockOwn(tx: Tx, ctx: CommandContext, dashboardId: string) {
  const [row] = await tx
    .select({
      ownerPrincipalId: dashboards.ownerPrincipalId,
      name: dashboards.name,
      rows: dashboards.rows,
      removedAt: dashboards.removedAt,
      rowVersion: dashboards.rowVersion,
    })
    .from(dashboards)
    .where(and(eq(dashboards.workspaceId, ctx.workspaceId), eq(dashboards.id, dashboardId)))
    .for("update");
  if (row !== undefined && row.ownerPrincipalId !== ctx.principalId) {
    throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "dashboard", referenceCode: dashboardId });
  }
  return row;
}

/**
 * Saves a new dashboard (expected version 0: none yet; it is stored as 1),
 * or one of the caller's own over the
 * version they last read. Saving what is already stored writes nothing but
 * the command.no_change event (#153).
 */
registerCommand<SaveMyDashboardPayload>({
  name: "save-my-dashboard",
  version: 1,
  ...MY_DASHBOARD_GATE,
  payloadSchema: saveMyDashboardPayload,
  async execute(tx, ctx, envelope, payload) {
    const current = await lockOwn(tx, ctx, payload.dashboardId);
    if (current?.removedAt != null) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "dashboard", referenceCode: payload.dashboardId });
    }
    const version = current?.rowVersion ?? 0;
    checkOptimisticVersion(envelope, version);

    const after = { name: payload.name, rows: payload.rows };
    if (current !== undefined && current.name === payload.name && sameRows(current.rows, payload.rows)) {
      await appendNoChangeAuditEvent(tx, ctx, envelope, after);
      return { recordId: payload.dashboardId, rowVersion: version };
    }

    const [written] =
      current === undefined
        ? await tx
            .insert(dashboards)
            .values({
              id: payload.dashboardId,
              workspaceId: ctx.workspaceId,
              ownerPrincipalId: ctx.principalId,
              name: payload.name,
              rows: payload.rows,
              createdByCommandId: envelope.commandId,
              updatedByCommandId: envelope.commandId,
            })
            // The same id saved by a racing first save since the lock above.
            .onConflictDoNothing()
            .returning({ rowVersion: dashboards.rowVersion })
        : await tx
            .update(dashboards)
            .set({
              name: payload.name,
              rows: payload.rows,
              updatedByCommandId: envelope.commandId,
              updatedAt: sql`now()`,
              rowVersion: version + 1,
            })
            .where(and(eq(dashboards.workspaceId, ctx.workspaceId), eq(dashboards.id, payload.dashboardId)))
            .returning({ rowVersion: dashboards.rowVersion });
    if (written === undefined) {
      throw new CommandError(409, "VERSION_CONFLICT", { expectedVersion: version, currentVersion: version + 1 });
    }

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: current === undefined ? "dashboard.created" : "dashboard.changed",
      entityType: "dashboard",
      entityId: payload.dashboardId,
      ...(current === undefined ? {} : { beforeState: { name: current.name, rows: current.rows } }),
      afterState: after,
      changedFields:
        current === undefined
          ? ["name", "rows"]
          : [
              ...(current.name === payload.name ? [] : ["name"]),
              ...(sameRows(current.rows, payload.rows) ? [] : ["rows"]),
            ],
    });
    return { recordId: payload.dashboardId, rowVersion: written.rowVersion };
  },
});

/** Marks one of the caller's own dashboards removed, at the version they last read. */
registerCommand<RemoveMyDashboardPayload>({
  name: "remove-my-dashboard",
  version: 1,
  ...MY_DASHBOARD_GATE,
  payloadSchema: removeMyDashboardPayload,
  async execute(tx, ctx, envelope, payload) {
    const current = await lockOwn(tx, ctx, payload.dashboardId);
    if (current === undefined || current.removedAt != null) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "dashboard", referenceCode: payload.dashboardId });
    }
    checkOptimisticVersion(envelope, current.rowVersion);
    const [written] = await tx
      .update(dashboards)
      .set({
        removedAt: sql`now()`,
        updatedByCommandId: envelope.commandId,
        updatedAt: sql`now()`,
        rowVersion: current.rowVersion + 1,
      })
      .where(and(eq(dashboards.workspaceId, ctx.workspaceId), eq(dashboards.id, payload.dashboardId)))
      .returning({ rowVersion: dashboards.rowVersion });
    if (written === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "dashboard", referenceCode: payload.dashboardId });
    }
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "dashboard.removed",
      entityType: "dashboard",
      entityId: payload.dashboardId,
      beforeState: { name: current.name },
      afterState: { removed: true },
      changedFields: ["removedAt"],
    });
    return { recordId: payload.dashboardId, rowVersion: written.rowVersion };
  },
});
