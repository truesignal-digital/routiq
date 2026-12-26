import { z } from "zod";
import { recordArtifact } from "./artifacts.js";

/**
 * Where a warranty stands today. In force: it has begun, today is not past its
 * last day, and the vehicle's latest odometer reading is not past its km limit.
 */
export const WARRANTY_STATES = ["IN_FORCE", "NOT_STARTED", "EXPIRED", "KM_PASSED", "ENDED"] as const;
export const warrantyState = z.enum(WARRANTY_STATES);
export type WarrantyState = z.infer<typeof warrantyState>;

export const assetWarrantyRead = z.object({
  id: z.uuid(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  kmLimit: z.number().int().positive().nullable(),
  /** The supplier's name as it stood when the warranty was written. */
  supplier: z.object({ id: z.uuid(), name: z.string() }),
  note: z.string().nullable(),
  /** Null once another row replaced it: only the latest version has a state. */
  state: warrantyState.nullable(),
  /**
   * True where a warranty that is not over has a km limit and the vehicle has
   * no odometer reading: it is judged by its dates alone, and the screen says so.
   */
  kmUnknown: z.boolean(),
  endReason: z.string().nullable(),
  supersedesWarrantyId: z.uuid().nullable(),
  supersededByWarrantyId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  /**
   * The paper that goes with these terms: this version's own files or, when it
   * brought none, those of the nearest version it replaced. Download each at
   * `GET /v1/assets/:assetId/warranties/:warrantyId/artifacts/:artifactId/download-url`.
   */
  artifacts: z.array(recordArtifact),
});

export const assetWarrantiesReadResponse = z.object({
  assetId: z.uuid(),
  /** Every version, the one that ends last first. */
  warranties: z.array(assetWarrantyRead),
});

export type AssetWarrantyRead = z.infer<typeof assetWarrantyRead>;
export type AssetWarrantiesReadResponse = z.infer<typeof assetWarrantiesReadResponse>;
