import { assetCodesQuery, type AssetCodes } from "@routiq/contracts";
import { and, asc, eq, inArray, notInArray, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { assets, workspaces } from "../db/schema.js";
import { DISPOSED } from "./assets.js";
import { ANY_ROLE, defineRead } from "./define-read.js";
import { invalidRequest } from "./read-gate.js";

/**
 * `GET /v1/assets/codes` (#768): the address each vehicle's printed code
 * holds. Not paged: a sheet missing the vehicles past the first page would
 * look complete. The address is built here from the deployment's setting,
 * because the browser may be on another host (a preview, the box itself).
 */
export function registerAssetCodeReadRoutes(
  app: FastifyInstance,
  db: Db,
  requireAuth: RequireAuth,
  publicOrigin: string | undefined,
) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/assets/codes", module: "ASSETS", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, auth, read }): Promise<AssetCodes> => {
      const query = assetCodesQuery.safeParse(req.query);
      if (!query.success) throw invalidRequest();
      if (publicOrigin === undefined) return { codes: null };

      const conditions: SQL[] = [
        eq(assets.workspaceId, auth.workspaceId),
        notInArray(assets.lifecycleStatus, [...DISPOSED]),
      ];
      if (auth.branchScope !== "ALL") conditions.push(inArray(assets.branchId, auth.branchScope));
      if (query.data.branchId !== undefined) conditions.push(eq(assets.branchId, query.data.branchId));
      if (query.data.assetId !== undefined) conditions.push(eq(assets.id, query.data.assetId));

      const rows = await read((tx) =>
        tx
          .select({
            id: assets.id,
            assetCode: assets.assetCode,
            registrationNumber: assets.registrationNumber,
            company: workspaces.slug,
          })
          .from(assets)
          .innerJoin(workspaces, eq(workspaces.id, assets.workspaceId))
          .where(and(...conditions))
          .orderBy(asc(assets.assetCode), asc(assets.id)),
      );
      return {
        codes: rows.map(({ company, ...vehicle }) => ({
          ...vehicle,
          address: `${publicOrigin}/assets/${vehicle.id}?company=${encodeURIComponent(company)}`,
        })),
      };
    },
  );
}
