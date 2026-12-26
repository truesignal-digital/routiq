import {
  assetWarrantiesReadResponse,
  DOCUMENT_READER_ROLES,
  type RecordArtifact,
  type WarrantyState,
} from "@routiq/contracts";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequireAuth } from "../auth/plugin.js";
import type { Db } from "../db/client.js";
import { meterReadings, vehicleWarranties } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { requireScopedAsset } from "./asset-scope.js";
import { currentBusinessDate } from "./business-date.js";
import { defineRead } from "./define-read.js";
import { invalidRequest } from "./read-gate.js";
import { commandArtifacts } from "./record-artifacts.js";
import { workspaceTimezone } from "./workspace-day.js";

type WarrantyVersion = typeof vehicleWarranties.$inferSelect;

/** Where a version stands on `today`; the last day and the exact km limit still count. */
export function warrantyStateOn(
  warranty: Pick<WarrantyVersion, "startDate" | "endDate" | "kmLimit" | "endReason">,
  today: string,
  odometer: number | null,
): WarrantyState {
  if (warranty.endReason !== null) return "ENDED";
  if (today > warranty.endDate) return "EXPIRED";
  if (warranty.kmLimit !== null && odometer !== null && odometer > warranty.kmLimit) return "KM_PASSED";
  return today < warranty.startDate ? "NOT_STARTED" : "IN_FORCE";
}

/** Every version of a vehicle's warranties, with the files each one brought. */
export async function warrantyVersions(tx: TenantTx, workspaceId: string, assetId: string) {
  const rows = await tx
    .select()
    .from(vehicleWarranties)
    .where(and(eq(vehicleWarranties.workspaceId, workspaceId), eq(vehicleWarranties.assetId, assetId)))
    .orderBy(desc(vehicleWarranties.endDate), desc(vehicleWarranties.createdAt), desc(vehicleWarranties.id));
  const files = await commandArtifacts(
    tx,
    workspaceId,
    rows.map((row) => row.createdByCommandId),
  );
  return { rows, files };
}

/**
 * The paper of one version. A correction or an early end rarely attaches the
 * contract again, so it keeps the nearest one before it. Undefined where no
 * version up to here has a file.
 */
export function warrantyFiles(
  rows: readonly WarrantyVersion[],
  files: ReadonlyMap<string, RecordArtifact[]>,
  warrantyId: string,
): { commandId: string; artifacts: RecordArtifact[] } | undefined {
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (let row = byId.get(warrantyId); row; row = byId.get(row.supersedesWarrantyId ?? "")) {
    const artifacts = files.get(row.createdByCommandId);
    if (artifacts) return { commandId: row.createdByCommandId, artifacts };
  }
  return undefined;
}

/**
 * The vehicle's latest odometer reading that no correction replaced. Not cut to
 * the caller's branches: a reading taken elsewhere can end a warranty, and the
 * response says where the warranty stands, never the reading.
 */
async function latestOdometer(tx: TenantTx, workspaceId: string, assetId: string): Promise<number | null> {
  const [reading] = await tx
    .select({ value: meterReadings.value })
    .from(meterReadings)
    .where(
      and(
        eq(meterReadings.workspaceId, workspaceId),
        eq(meterReadings.assetId, assetId),
        eq(meterReadings.readingType, "ODOMETER"),
        isNull(meterReadings.supersededById),
      ),
    )
    .orderBy(desc(meterReadings.observedAt), desc(meterReadings.createdAt), desc(meterReadings.id))
    .limit(1);
  return reading ? Number(reading.value) : null;
}

/** The warranties of one vehicle and where each stands today (#767). */
export function registerWarrantyReadRoutes(app: FastifyInstance, db: Db, requireAuth: RequireAuth) {
  defineRead(
    app,
    { db, requireAuth },
    {
      path: "/v1/assets/:assetId/warranties",
      module: "ASSETS",
      roles: DOCUMENT_READER_ROLES,
      branchScope: "per-record",
    },
    async ({ req, auth, read }) => {
      const params = z.object({ assetId: z.uuid() }).safeParse(req.params);
      if (!params.success) throw invalidRequest();
      const { assetId } = params.data;
      return read(async (tx) => {
        await requireScopedAsset(tx, auth, assetId);
        const { rows, files } = await warrantyVersions(tx, auth.workspaceId, assetId);
        const odometer = await latestOdometer(tx, auth.workspaceId, assetId);
        const today = currentBusinessDate(new Date(), await workspaceTimezone(tx, auth.workspaceId));
        const replacedBy = new Map(rows.map((row) => [row.supersedesWarrantyId, row.id]));
        return assetWarrantiesReadResponse.parse({
          assetId,
          warranties: rows.map((row) => {
            const supersededBy = replacedBy.get(row.id) ?? null;
            const state = supersededBy === null ? warrantyStateOn(row, today, odometer) : null;
            return {
              id: row.id,
              startDate: row.startDate,
              endDate: row.endDate,
              kmLimit: row.kmLimit,
              supplier: { id: row.supplierId, name: row.supplierName },
              note: row.note,
              state,
              kmUnknown:
                row.kmLimit !== null && odometer === null && (state === "IN_FORCE" || state === "NOT_STARTED"),
              endReason: row.endReason,
              supersedesWarrantyId: row.supersedesWarrantyId,
              supersededByWarrantyId: supersededBy,
              createdAt: row.createdAt.toISOString(),
              artifacts: warrantyFiles(rows, files, row.id)?.artifacts ?? [],
            };
          }),
        });
      });
    },
  );
}
