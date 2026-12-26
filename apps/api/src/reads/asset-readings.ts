import {
  assetReadingsQuery,
  assetReadingsResponse,
  type ListSort,
} from "@routiq/contracts";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { AuthContext } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { activities, commands, meterReadings, principals } from "../db/schema.js";
import { toActor } from "./actors.js";
import { requireScopedAsset } from "./asset-scope.js";
import { currentBusinessDate } from "./business-date.js";
import {
  bindTimestampText,
  decodeTimestampCursor,
  encodeKeysetCursor,
  microsecondKey,
} from "./cursor.js";
import { invalidRequest, sendReadFailure } from "./read-gate.js";
import { serializeMinor } from "./serialize-minor.js";
import { readableTripSql } from "./trip-scope.js";
import { ANY_ROLE, defineRead } from "./define-read.js";
import { workspaceTimezone } from "./workspace-day.js";

const readingSort: ListSort<"observedAt"> = { field: "observedAt", direction: "desc" };

/**
 * Which of an in-scope vehicle's readings the caller may see, by the history
 * read's rule (#58): a reading taken during a job belongs to the job's branch,
 * a standalone one to the vehicle's — already checked by the caller. Undefined
 * when the caller holds every branch.
 */
export function readingBranchScope(auth: AuthContext): SQL | undefined {
  if (auth.branchScope === "ALL") return undefined;
  return or(
    isNull(meterReadings.activityId),
    sql`exists (
      select 1 from ${activities}
      where ${activities.workspaceId} = ${meterReadings.workspaceId}
        and ${activities.id} = ${meterReadings.activityId}
        and ${inArray(activities.branchId, auth.branchScope)}
    )`,
  );
}

export function registerAssetReadingReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  /**
   * Every observation of the vehicle's meters, superseded ones included and
   * flagged. Owned by ASSETS, the module whose command records them (#755).
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/assets/:assetId/readings", module: "ASSETS", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, reply, auth, read }) => {
      try {
        const params = z.object({ assetId: z.uuid() }).safeParse(req.params);
        const query = assetReadingsQuery.safeParse(req.query);
        if (!params.success || !query.success) throw invalidRequest();
        const { assetId } = params.data;
        const { readingType, cursor, limit } = query.data;

        const decodedCursor = cursor ? decodeTimestampCursor(cursor, readingSort) : undefined;
        if (cursor && !decodedCursor) throw invalidRequest();

        const { rows, timezone } = await read(async (tx) => {
          await requireScopedAsset(tx, auth, assetId);

          const conditions: SQL[] = [
            eq(meterReadings.workspaceId, auth.workspaceId),
            eq(meterReadings.assetId, assetId),
          ];
          const scope = readingBranchScope(auth);
          if (scope) conditions.push(scope);
          if (readingType) conditions.push(eq(meterReadings.readingType, readingType));
          if (decodedCursor) {
            // Same-instant readings fall back to the order they were recorded;
            // the boundary row's created_at is looked up so the cursor keeps its shape.
            const at = bindTimestampText(decodedCursor.value);
            const recorded = sql`(select m.created_at from meter_readings m where m.workspace_id = ${auth.workspaceId} and m.id = ${decodedCursor.id})`;
            conditions.push(
              or(
                sql`${meterReadings.observedAt} < ${at}`,
                and(sql`${meterReadings.observedAt} = ${at}`, sql`${meterReadings.createdAt} < ${recorded}`),
                and(
                  sql`${meterReadings.observedAt} = ${at}`,
                  sql`${meterReadings.createdAt} = ${recorded}`,
                  sql`${meterReadings.id} > ${decodedCursor.id}`,
                ),
              )!,
            );
          }

          const found = await tx
            .select({
              id: meterReadings.id,
              readingType: meterReadings.readingType,
              value: meterReadings.value,
              observedAt: meterReadings.observedAt,
              observedAtKey: microsecondKey(meterReadings.observedAt),
              source: meterReadings.source,
              // From the joined trip, so both are null when the reader may
              // not read it (#594): a driver sees their own trips' numbers only.
              activityId: activities.id,
              activityNumber: activities.activityNumber,
              supersededById: meterReadings.supersededById,
              supersedeReason: meterReadings.supersedeReason,
              origin: commands.origin,
              importRowId: commands.importRowId,
              principalId: commands.tenantActorPrincipalId,
              displayName: principals.displayName,
              scope: commands.scope,
            })
            .from(meterReadings)
            .innerJoin(
              commands,
              and(
                eq(commands.workspaceId, meterReadings.workspaceId),
                eq(commands.id, meterReadings.createdByCommandId),
              ),
            )
            .leftJoin(
              activities,
              and(
                eq(activities.workspaceId, meterReadings.workspaceId),
                eq(activities.id, meterReadings.activityId),
                readableTripSql(auth),
              ),
            )
            .leftJoin(principals, eq(principals.id, commands.tenantActorPrincipalId))
            .where(and(...conditions))
            .orderBy(desc(meterReadings.observedAt), desc(meterReadings.createdAt), asc(meterReadings.id))
            .limit(limit + 1);
          return { rows: found, timezone: await workspaceTimezone(tx, auth.workspaceId) };
        });

        const pageRows = rows.slice(0, limit);
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          rows.length > limit && last
            ? encodeKeysetCursor(readingSort, last.observedAtKey, last.id)
            : null;

        return assetReadingsResponse.parse({
          items: pageRows.map((row) => ({
            id: row.id,
            readingType: row.readingType,
            value: serializeMinor(row.value),
            observedAt: row.observedAt.toISOString(),
            observedOn: row.importRowId === null ? null : currentBusinessDate(row.observedAt, timezone),
            source: row.source,
            activityId: row.activityId,
            activityNumber: row.activityNumber,
            supersededById: row.supersededById,
            supersedeReason: row.supersedeReason,
            recordedBy: toActor(row),
            origin: row.origin,
          })),
          nextCursor,
        });
      } catch (error) {
        return sendReadFailure(req, reply, error, "asset readings");
      }
    },
  );
}
