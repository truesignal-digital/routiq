import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * "I'm on it" on an OPEN problem (#885). It says who is dealing with it and
 * reserves nothing: anyone who may repair can still plan, resolve or take it.
 *
 * - `TAKE`: nobody is on it, now I am. Refused with `ISSUE_ALREADY_TAKEN` and
 *   the other person's name when somebody tapped first, whatever the caller's
 *   screen showed. Needs no version for that reason.
 * - `TAKE_OVER`: I replace the person the screen names, so it quotes the
 *   version it was read at.
 * - `LET_GO`: I am no longer on it, and nobody is.
 */
export const takeIssueActions = ["TAKE", "TAKE_OVER", "LET_GO"] as const;

export const takeIssuePayload = z.strictObject({
  issueId: z.uuid(),
  action: z.enum(takeIssueActions),
});

export const takeIssueCommand = z.object({
  name: z.literal("take-issue"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: takeIssuePayload,
});

export type TakeIssuePayload = z.infer<typeof takeIssuePayload>;
export type TakeIssueCommand = z.infer<typeof takeIssueCommand>;
