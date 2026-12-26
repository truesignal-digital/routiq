import {
  vehicleHistoryQuery,
  vehicleHistoryResponse,
  vehicleStoriesQuery,
  vehicleStoriesResponse,
} from "@routiq/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { requireScopedAsset } from "./asset-scope.js";
import { decodeTimestampCursor } from "./cursor.js";
import { ANY_ROLE, defineRead } from "./define-read.js";
import { historySort, peopleIn, readLines, toVehicleLine, type HistoryContext } from "./history-lines.js";
import { readStories } from "./history-stories.js";
import { invalidRequest, sendReadFailure } from "./read-gate.js";
import { workspaceTimezone } from "./workspace-day.js";

const assetParams = z.object({ assetId: z.uuid() });

export function registerAssetHistoryReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
) {
  /**
   * Everything that happened to the vehicle and the records it owns, newest
   * first, line by line; `story` asks for one story's lines. Gated by ASSETS;
   * each source by its own module and `visibleTo`, money by the caller's money
   * scope, parts by the caller's stores and a detail edit's purchase price by
   * the ledger.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/assets/:assetId/history", module: "ASSETS", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, reply, auth, modules, read }) => {
      try {
        const params = assetParams.safeParse(req.params);
        const query = vehicleHistoryQuery.safeParse(req.query);
        if (!params.success || !query.success) throw invalidRequest();
        const { assetId } = params.data;
        const { kind: kinds, person, from, to, story, cursor, limit } = query.data;

        const position = cursor ? decodeTimestampCursor(cursor, historySort) : undefined;
        if (cursor && !position) throw invalidRequest();

        const page = await read(async (tx) => {
          await requireScopedAsset(tx, auth, assetId);
          const context: HistoryContext = {
            auth,
            modules,
            scope: { of: "vehicle", assetId },
            told: story !== undefined,
            timezone: await workspaceTimezone(tx, auth.workspaceId),
          };
          return readLines(tx, context, {
            story,
            filter: { kinds, person, from, to },
            cursor: position,
            limit,
          });
        });
        return vehicleHistoryResponse.parse({
          items: page.lines.map(toVehicleLine),
          nextCursor: page.nextCursor,
        });
      } catch (error) {
        return sendReadFailure(req, reply, error, "vehicle history");
      }
    },
  );

  /**
   * The same history as stories: one per problem, trip or lone record, by the
   * same gates line by line. What the caller may not read is not in the count,
   * the sums or the newest line either.
   */
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/assets/:assetId/stories", module: "ASSETS", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, reply, auth, modules, read }) => {
      try {
        const params = assetParams.safeParse(req.params);
        const query = vehicleStoriesQuery.safeParse(req.query);
        if (!params.success || !query.success) throw invalidRequest();
        const { assetId } = params.data;
        const { kind: kinds, person, from, to, cursor, limit } = query.data;

        const position = cursor ? decodeTimestampCursor(cursor, historySort) : undefined;
        if (cursor && !position) throw invalidRequest();

        const page = await read(async (tx) => {
          await requireScopedAsset(tx, auth, assetId);
          const context: HistoryContext = {
            auth,
            modules,
            scope: { of: "vehicle", assetId },
            told: true,
            timezone: await workspaceTimezone(tx, auth.workspaceId),
          };
          const { stories, nextCursor } = await readStories(tx, context, {
            filter: { kinds, person, from, to },
            cursor: position,
            limit,
          });
          // The choices of the filter do not change from page to page.
          const people = position === undefined ? await peopleIn(tx, context) : [];
          return { items: stories, nextCursor, people };
        });
        return vehicleStoriesResponse.parse(page);
      } catch (error) {
        return sendReadFailure(req, reply, error, "vehicle stories");
      }
    },
  );
}
