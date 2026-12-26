import {
  NOTIFICATION_FACTS,
  NOTIFICATION_LIST_LIMIT,
  notificationCountResponse,
  notificationsResponse,
  type ModuleCode,
  type NotificationEvent,
} from "@routiq/contracts";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import { tenantCommand } from "../commands/dispatcher.js";
import { asksForDecision, NOTICE_COMMANDS } from "../commands/notices/events.js";
import type { Db } from "../db/client.js";
import { notifications } from "../db/schema.js";
import { commandActors } from "./actors.js";
import { ANY_ROLE, defineRead } from "./define-read.js";

const EVENTS = Object.keys(NOTIFICATION_FACTS) as NotificationEvent[];

/** The kinds that still mean something to this reader: their module is on, and a decision is still theirs to make. */
function visibleEvents(auth: AuthContext, modules: ReadonlySet<ModuleCode>): NotificationEvent[] {
  return EVENTS.filter((event) => {
    const { module, allowedRoles } = tenantCommand(NOTICE_COMMANDS[event]);
    return modules.has(module) && (!asksForDecision(event) || allowedRoles.includes(auth.role));
  });
}

/**
 * The caller's own notices. Access is asked again at each read, not only when
 * the notice was written: somebody moved to another branch stops seeing the
 * records of the old one.
 */
function readableNotices(auth: AuthContext, modules: ReadonlySet<ModuleCode>): SQL {
  const conditions: SQL[] = [
    eq(notifications.workspaceId, auth.workspaceId),
    eq(notifications.membershipId, auth.membershipId),
    inArray(notifications.event, visibleEvents(auth, modules)),
  ];
  if (auth.branchScope !== "ALL") conditions.push(inArray(notifications.branchId, auth.branchScope));
  return and(...conditions)!;
}

/** `GET /v1/notifications` and its count (#756): the bell in the header of every page. */
export function registerNotificationsReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  const gate = { module: "CORE", roles: ANY_ROLE, branchScope: "per-record" } as const;

  defineRead(app, { db, requireAuth }, { path: "/v1/notifications/count", ...gate }, async ({ auth, modules, read }) => {
    const [row] = await read((tx) =>
      tx
        .select({ unread: sql<number>`count(*)::integer` })
        .from(notifications)
        .where(
          and(readableNotices(auth, modules), isNull(notifications.readAt), isNull(notifications.settledAt)),
        ),
    );
    return notificationCountResponse.parse({ unread: row?.unread ?? 0 });
  });

  defineRead(app, { db, requireAuth }, { path: "/v1/notifications", ...gate }, async ({ auth, modules, read }) =>
    read(async (tx) => {
      const rows = await tx
        .select()
        .from(notifications)
        .where(readableNotices(auth, modules))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(NOTIFICATION_LIST_LIMIT);
      const actors = await commandActors(
        tx,
        auth.workspaceId,
        rows.flatMap((row) => (row.createdByCommandId === null ? [] : [row.createdByCommandId])),
      );
      return notificationsResponse.parse({
        items: rows.map((row) => ({
          id: row.id,
          event: row.event,
          entityId: row.entityId,
          facts: row.facts,
          status: row.settledAt !== null ? "SETTLED" : row.readAt !== null ? "READ" : "UNREAD",
          createdAt: row.createdAt.toISOString(),
          actorName:
            row.createdByCommandId === null ? null : (actors.get(row.createdByCommandId)?.displayName ?? null),
        })),
      });
    }),
  );
}
