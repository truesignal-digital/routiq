import {
  listQuery,
  memberListResponse,
  memberListSortFields,
  memberStatus,
  ROLES,
  type ListSort,
  type MemberListSortField,
  type MemberStatus,
} from "@routiq/contracts";
import { and, arrayContained, arrayContains, eq, gt, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { credentials, memberships, persons, principals, signInDevices } from "../db/schema.js";
import {
  afterKeyset,
  bindText,
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetOrderBy,
  type KeysetColumn,
} from "./cursor.js";
import { ADMINISTRATORS, defineRead } from "./define-read.js";
import { likePattern } from "./like-pattern.js";

const listQuerySchema = listQuery(
  {
    /**
     * Off by default: the screen shows who works here, and a former employee
     * is one toggle away rather than mixed into the everyday list. The list is
     * still where reactivation happens, so hiding them can never be permanent.
     */
    includeDeactivated: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value === "true"),
    /** One status only; naming DEACTIVATED needs no `includeDeactivated`. */
    status: memberStatus.optional(),
    role: z.enum(ROLES).optional(),
    /** The members who work in this branch, those of every branch included. */
    branchId: z.uuid().optional(),
    /** Matches the name or the username. */
    search: z.string().trim().min(1).max(120).optional(),
  },
  { sortFields: memberListSortFields },
);

const defaultMemberSort: ListSort<MemberListSortField> = {
  field: "displayName",
  direction: "asc",
};

const memberSortColumns: Record<MemberListSortField, KeysetColumn> = {
  displayName: { column: principals.displayName, bind: bindText },
};

/**
 * The Users screen, as one query. Membership is the spine — a workspace's
 * people are its memberships — with the principal supplying the name and the
 * credential the login, left-joined because a member may hold no credential.
 *
 * DIRECTOR and ADMIN only, matching the commands the screen sends: usernames
 * and lockout state are administrative facts, not directory information every
 * role reads. An ADMIN scoped to some branches sees the members whose every
 * branch is one of theirs, the members the member commands let them reach;
 * a member who also works elsewhere, or everywhere, is Direction's to see.
 */
export function registerMemberReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/members", module: "CORE", roles: ADMINISTRATORS, branchScope: "workspace" },
    async ({ req, reply, auth, read }) => {
      try {
        const parsedQuery = listQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }
        const { includeDeactivated, status, role, branchId, search, cursor, limit } = parsedQuery.data;
        const sort = parsedQuery.data.sort ?? defaultMemberSort;
        const sortColumn = memberSortColumns[sort.field];

        const decodedCursor = cursor ? decodeKeysetCursor(cursor, sort) : undefined;
        if (cursor && !decodedCursor) {
          return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
        }

        const conditions: SQL[] = [eq(memberships.workspaceId, auth.workspaceId)];
        if (status !== undefined) {
          conditions.push(memberStatusSql(status));
        } else if (!includeDeactivated) {
          conditions.push(isNull(memberships.deactivatedAt));
        }
        if (role !== undefined) conditions.push(eq(memberships.role, role));
        if (branchId !== undefined) {
          conditions.push(
            or(eq(memberships.allBranches, true), arrayContains(memberships.branchIds, [branchId]))!,
          );
        }
        if (search !== undefined) {
          const pattern = likePattern(search);
          conditions.push(or(ilike(principals.displayName, pattern), ilike(credentials.username, pattern))!);
        }
        if (auth.branchScope !== "ALL") {
          conditions.push(
            eq(memberships.allBranches, false),
            arrayContained(memberships.branchIds, auth.branchScope),
          );
        }
        if (decodedCursor) {
          conditions.push(
            afterKeyset(sortColumn, sort.direction, memberships.principalId, decodedCursor),
          );
        }

        const rows = await read((tx) =>
          tx
            .select({
              principalId: memberships.principalId,
              displayName: principals.displayName,
              username: credentials.username,
              role: memberships.role,
              allBranches: memberships.allBranches,
              branchIds: memberships.branchIds,
              deactivatedAt: memberships.deactivatedAt,
              lockedUntil: memberLockedUntil,
              pinChangeRequired: credentials.pinChangeRequired,
              rowVersion: memberships.rowVersion,
              createdAt: memberships.createdAt,
              personId: persons.id,
              personBranchId: persons.branchId,
              personRowVersion: persons.rowVersion,
            })
            .from(memberships)
            .innerJoin(principals, eq(principals.id, memberships.principalId))
            .leftJoin(
              credentials,
              and(
                eq(credentials.workspaceId, memberships.workspaceId),
                eq(credentials.principalId, memberships.principalId),
              ),
            )
            .leftJoin(
              persons,
              and(
                eq(persons.workspaceId, memberships.workspaceId),
                eq(persons.membershipId, memberships.id),
                auth.branchScope === "ALL" ? undefined : inArray(persons.branchId, auth.branchScope),
              ),
            )
            .where(and(...conditions))
            .orderBy(...keysetOrderBy(sortColumn, sort.direction, memberships.principalId))
            // One extra row is the has-next probe, never returned.
            .limit(limit + 1),
        );

        const hasNextPage = rows.length > limit;
        const now = Date.now();
        const items = rows.slice(0, limit).map((row) => ({
          principalId: row.principalId,
          displayName: row.displayName,
          username: row.username,
          role: row.role,
          branchScope: row.allBranches ? ("ALL" as const) : row.branchIds,
          status: memberStatusOf(row, now),
          rowVersion: row.rowVersion,
          person:
            row.personId === null || row.personBranchId === null || row.personRowVersion === null
              ? null
              : { id: row.personId, branchId: row.personBranchId, rowVersion: row.personRowVersion },
          createdAt: row.createdAt.toISOString(),
        }));

        let nextCursor: string | null = null;
        if (hasNextPage && items.length > 0) {
          const last = items[items.length - 1]!;
          nextCursor = encodeKeysetCursor(sort, last.displayName, last.principalId);
        }

        return memberListResponse.parse({ items, nextCursor });
      } catch (error) {
        req.log.error({ err: error }, "member list read failed");
        return reply.status(500).send({ error: { code: "READ_FAILED" } });
      }
    },
  );
}

/**
 * The latest lock this person has anywhere: on their login, or on one device
 * they use (#962). Either way a PIN reset is what lifts it.
 */
const memberLockedUntil = sql<Date | null>`greatest(${credentials.lockedUntil}, (
  select max(${signInDevices.lockedUntil}) from ${signInDevices}
  where ${signInDevices.workspaceId} = ${memberships.workspaceId}
    and ${signInDevices.principalId} = ${memberships.principalId}
))`.mapWith(credentials.lockedUntil);

/**
 * Deactivation outranks a lockout: a revoked member who was also locked out is
 * revoked, and showing "Verrouillé" would suggest waiting or a new PIN fixes
 * it. A lockout is read off `locked_until` rather than stored, so it lapses on
 * its own with nothing to sweep. `memberStatusSql` is the same rule as a filter.
 */
function memberStatusOf(
  {
    deactivatedAt,
    lockedUntil,
    pinChangeRequired,
  }: { deactivatedAt: Date | null; lockedUntil: Date | null; pinChangeRequired: boolean | null },
  now: number,
): MemberStatus {
  if (deactivatedAt !== null) return "DEACTIVATED";
  if (lockedUntil !== null && lockedUntil.getTime() > now) return "LOCKED";
  if (pinChangeRequired === true) return "PIN_PENDING";
  return "ACTIVE";
}

function memberStatusSql(status: MemberStatus): SQL {
  if (status === "DEACTIVATED") return isNotNull(memberships.deactivatedAt);
  const locked = gt(memberLockedUntil, sql`now()`);
  const unlocked = or(isNull(memberLockedUntil), sql`${memberLockedUntil} <= now()`);
  const pending = eq(credentials.pinChangeRequired, true);
  const settled = or(isNull(credentials.pinChangeRequired), eq(credentials.pinChangeRequired, false));
  const working = isNull(memberships.deactivatedAt);
  if (status === "LOCKED") return and(working, locked)!;
  return and(working, unlocked, status === "PIN_PENDING" ? pending : settled)!;
}
