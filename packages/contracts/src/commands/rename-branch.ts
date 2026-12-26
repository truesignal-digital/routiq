import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { branchName, branchTimezone } from "./branch-fields.js";

/**
 * `code` is deliberately absent: it is the natural key embedded in record
 * numbering (`DLA-2026-00004`), so renaming a branch changes its display name
 * and nothing a printed waybill already carries.
 */
export const renameBranchPayload = z.strictObject({
  branchId: z.uuid(),
  name: branchName,
});

export const renameBranchCommand = z.strictObject({
  name: z.literal("rename-branch"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: renameBranchPayload,
});

/** v2: the time zone too (#887). `code` stays out, for the reason above. */
export const updateBranchPayload = z
  .strictObject({
    branchId: z.uuid(),
    name: branchName.optional(),
    timezone: branchTimezone.optional(),
  })
  .refine((payload) => payload.name !== undefined || payload.timezone !== undefined, {
    message: "name or timezone must be present",
  });

export const updateBranchCommand = z.strictObject({
  name: z.literal("rename-branch"),
  version: z.literal(2),
  envelope: commandEnvelope,
  payload: updateBranchPayload,
});

export type UpdateBranchPayload = z.infer<typeof updateBranchPayload>;
export type RenameBranchCommand = z.infer<typeof renameBranchCommand>;
export type RenameBranchPayload = z.infer<typeof renameBranchPayload>;
