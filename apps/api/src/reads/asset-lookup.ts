import { assetLookupQuery, plateKey, type AssetLookup } from "@routiq/contracts";
import { and, asc, eq, inArray, or, type SQL } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { RequireAuth } from "../auth/plugin.js";
import { hasPlateKey } from "../commands/asset-identity.js";
import type { Db } from "../db/client.js";
import { assets } from "../db/schema.js";
import { ANY_ROLE, defineRead } from "./define-read.js";
import { invalidRequest } from "./read-gate.js";

/**
 * `GET /v1/assets/lookup` (#768): the vehicle whose number or plate was typed
 * because its code did not scan. Case, spaces and dashes do not count, so
 * `vh 1` finds VH1 and never VH10. Sold and scrapped vehicles answer too:
 * their page still opens.
 */
export function registerAssetLookupReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    { path: "/v1/assets/lookup", module: "ASSETS", roles: ANY_ROLE, branchScope: "per-record" },
    async ({ req, auth, read }): Promise<AssetLookup> => {
      const query = assetLookupQuery.safeParse(req.query);
      if (!query.success) throw invalidRequest();
      const typed = query.data.number;
      // Only spaces and dashes: an empty key would match every plate noted as "-".
      if (plateKey(typed) === "") return { vehicles: [] };

      const conditions: (SQL | undefined)[] = [
        eq(assets.workspaceId, auth.workspaceId),
        or(hasPlateKey(assets.assetCode, typed), hasPlateKey(assets.registrationNumber, typed)),
      ];
      if (auth.branchScope !== "ALL") conditions.push(inArray(assets.branchId, auth.branchScope));

      const vehicles = await read((tx) =>
        tx
          .select({
            id: assets.id,
            assetCode: assets.assetCode,
            registrationNumber: assets.registrationNumber,
          })
          .from(assets)
          .where(and(...conditions))
          .orderBy(asc(assets.assetCode), asc(assets.id)),
      );

      // VH1 and VH-1 can both exist: the one written as typed wins.
      const asWritten = (value: string | null) => value?.toUpperCase() === typed.toUpperCase();
      const exact = vehicles.filter((vehicle) => asWritten(vehicle.assetCode) || asWritten(vehicle.registrationNumber));
      return { vehicles: exact.length > 0 ? exact : vehicles };
    },
  );
}
