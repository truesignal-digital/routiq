import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { arrangeMyDashboardPayload, LEDGER_READER_ROLES, type ArrangeMyDashboardPayload } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { dashboardLayouts } from "../db/schema.js";
import {
  appendAuditEvent,
  appendNoChangeAuditEvent,
  checkOptimisticVersion,
  CommandError,
  registerCommand,
} from "./dispatcher.js";

/**
 * Keeps how the caller arranged the Dashboard (#883), over the version they
 * last read, so a second device never replaces an arrangement it has not seen.
 * The owner is the session's. Same gate as the dashboards of my-dashboards.ts.
 */
registerCommand<ArrangeMyDashboardPayload>({
  name: "arrange-my-dashboard",
  version: 1,
  module: "FINANCE",
  allowedRoles: LEDGER_READER_ROLES,
  branchAuthorization: { kind: "workspace" },
  payloadSchema: arrangeMyDashboardPayload,
  async execute(tx, ctx, envelope, { cards }) {
    const own = and(
      eq(dashboardLayouts.workspaceId, ctx.workspaceId),
      eq(dashboardLayouts.ownerPrincipalId, ctx.principalId),
    );
    const [current] = await tx
      .select({ id: dashboardLayouts.id, cards: dashboardLayouts.cards, rowVersion: dashboardLayouts.rowVersion })
      .from(dashboardLayouts)
      .where(own)
      .for("update");
    const version = current?.rowVersion ?? 0;
    checkOptimisticVersion(envelope, version);

    if (current !== undefined && isDeepStrictEqual(current.cards, cards)) {
      await appendNoChangeAuditEvent(tx, ctx, envelope, { cards });
      return { recordId: current.id, rowVersion: version };
    }

    const [written] =
      current === undefined
        ? await tx
            .insert(dashboardLayouts)
            .values({
              id: randomUUID(),
              workspaceId: ctx.workspaceId,
              ownerPrincipalId: ctx.principalId,
              cards,
              createdByCommandId: envelope.commandId,
              updatedByCommandId: envelope.commandId,
            })
            // A first save from another device since the lock above.
            .onConflictDoNothing()
            .returning({ id: dashboardLayouts.id, rowVersion: dashboardLayouts.rowVersion })
        : await tx
            .update(dashboardLayouts)
            .set({ cards, updatedByCommandId: envelope.commandId, updatedAt: sql`now()`, rowVersion: version + 1 })
            .where(own)
            .returning({ id: dashboardLayouts.id, rowVersion: dashboardLayouts.rowVersion });
    if (written === undefined) {
      throw new CommandError(409, "VERSION_CONFLICT", { expectedVersion: version, currentVersion: version + 1 });
    }

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "dashboard.arranged",
      entityType: "dashboard_layout",
      entityId: written.id,
      ...(current === undefined ? {} : { beforeState: { cards: current.cards } }),
      afterState: { cards },
      changedFields: ["cards"],
    });
    return { recordId: written.id, rowVersion: written.rowVersion };
  },
});
