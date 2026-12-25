import { markNotificationsReadPayload, type MarkNotificationsReadPayload } from "@routiq/contracts";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { notifications } from "../db/schema.js";
import {
  appendAuditEvent,
  appendNoChangeAuditEvent,
  CommandError,
  registerCommand,
  type CommandDefinition,
} from "./dispatcher.js";

/**
 * A member has seen a notice, or everything up to one (#756). Only their own:
 * another person's notice answers as one that does not exist.
 */
export const markNotificationsRead: CommandDefinition<MarkNotificationsReadPayload> = {
  name: "mark-notifications-read",
  version: 1,
  module: "CORE",
  allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"],
  payloadSchema: markNotificationsReadPayload,
  branchAuthorization: { kind: "workspace" },

  async execute(tx, ctx, envelope, payload) {
    const mine = and(
      eq(notifications.workspaceId, ctx.workspaceId),
      eq(notifications.membershipId, ctx.membershipId),
    );
    const [named] = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(mine, eq(notifications.id, payload.notificationId)));
    if (named === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "notification",
        referenceId: payload.notificationId,
      });
    }

    // A row another command holds is being settled, or read in another tab:
    // either way it leaves the count, so waiting for it would only risk a
    // deadlock with a decision that settles several people's notices.
    const unread = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          mine,
          isNull(notifications.readAt),
          isNull(notifications.settledAt),
          payload.andOlder
            ? sql`(${notifications.createdAt}, ${notifications.id}) <= (
                select newest.created_at, newest.id from ${notifications} newest
                where newest.workspace_id = ${ctx.workspaceId} and newest.id = ${named.id}
              )`
            : eq(notifications.id, named.id),
        ),
      )
      .for("update", { skipLocked: true });
    const ids = unread.map((row) => row.id);

    if (ids.length === 0) {
      await appendNoChangeAuditEvent(tx, ctx, envelope, { notificationId: named.id, andOlder: payload.andOlder });
      return { recordId: named.id, rowVersion: 1 };
    }

    await tx
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(mine, inArray(notifications.id, ids)));

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "notification.read",
      entityType: "notification",
      entityId: named.id,
      afterState: { notificationIds: ids },
      changedFields: ["readAt"],
    });
    return { recordId: named.id, rowVersion: 1 };
  },
};

registerCommand(markNotificationsRead);
