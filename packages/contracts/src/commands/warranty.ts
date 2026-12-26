import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/** The longest odometer limit a warranty may carry; the same ceiling as a part's. */
export const WARRANTY_KM_MAX = 10_000_000;

/**
 * `record-warranty.v1`: a supplier's cover on one vehicle (#767). A vehicle may
 * hold several at once. A correction names the warranty it replaces with
 * `supersedesWarrantyId`; the original stays as it was written.
 */
export const recordWarrantyPayload = z
  .strictObject({
    warrantyId: z.uuid(),
    assetId: z.uuid(),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    /** Odometer reading the cover stops at; absent, only the dates decide. */
    kmLimit: z.number().int().positive().max(WARRANTY_KM_MAX).optional(),
    supplierId: z.uuid(),
    /** What is covered, as the team says it: engine, bodywork. */
    note: z.string().trim().min(1).max(500).optional(),
    supersedesWarrantyId: z.uuid().optional(),
  })
  .refine((payload) => payload.startDate <= payload.endDate, {
    message: "endDate must not be before startDate",
    path: ["endDate"],
  });

export const recordWarrantyCommand = z.object({
  name: z.literal("record-warranty"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: recordWarrantyPayload,
});

/**
 * `end-warranty.v1`: the cover stopped before its date (refused, cancelled by
 * the supplier). Recorded as a new row, `warrantyId`, that carries the terms of
 * `endsWarrantyId` and the reason.
 */
export const endWarrantyPayload = z.strictObject({
  warrantyId: z.uuid(),
  assetId: z.uuid(),
  endsWarrantyId: z.uuid(),
  reason: z.string().trim().min(1).max(500),
});

export const endWarrantyCommand = z.object({
  name: z.literal("end-warranty"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: endWarrantyPayload,
});

export type RecordWarrantyPayload = z.infer<typeof recordWarrantyPayload>;
export type RecordWarrantyCommand = z.infer<typeof recordWarrantyCommand>;
export type EndWarrantyPayload = z.infer<typeof endWarrantyPayload>;
export type EndWarrantyCommand = z.infer<typeof endWarrantyCommand>;
