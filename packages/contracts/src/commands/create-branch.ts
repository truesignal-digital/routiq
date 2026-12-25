import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { branchCode, branchName, branchTimezone } from "./branch-fields.js";

export const createBranchPayload = z.strictObject({
  branchId: z.uuid(),
  code: branchCode,
  name: branchName,
  timezone: branchTimezone.optional(),
});

export const createBranchCommand = z.strictObject({
  name: z.literal("create-branch"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: createBranchPayload,
});

export type CreateBranchCommand = z.infer<typeof createBranchCommand>;
export type CreateBranchPayload = z.infer<typeof createBranchPayload>;
