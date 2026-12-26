import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

const fields = {
  workOrderId: z.uuid(),
  reason: z.string().trim().min(1).max(500),
};

/**
 * Sends a declared completion back: COMPLETION_SUBMITTED → APPROVED. The work
 * stays open — costs can be corrected and the completion resubmitted — so this
 * is not a terminal refusal the way reject-work-order is.
 */
export const rejectWorkOrderCompletionV1Payload = z.object(fields);

/**
 * v2 (#764): the refusal also puts a problem back in To do. The one behind the
 * repair, or a new one with the same reason and photos when there is none.
 * Photos travel in the envelope's `sourceArtifactIds`.
 */
export const rejectWorkOrderCompletionPayload = z.strictObject({
  ...fields,
  /** As in report-repair-not-fixed: `true` takes the vehicle off the road. */
  safetyCritical: z.boolean().optional(),
  /** The problem to create when no problem was behind the repair; ignored otherwise. */
  newIssueId: z.uuid(),
});

export const rejectWorkOrderCompletionCommand = z.object({
  name: z.literal("reject-work-order-completion"),
  version: z.literal(2),
  envelope: commandEnvelope,
  payload: rejectWorkOrderCompletionPayload,
});

export type RejectWorkOrderCompletionPayload = z.infer<
  typeof rejectWorkOrderCompletionPayload
>;
export type RejectWorkOrderCompletionCommand = z.infer<
  typeof rejectWorkOrderCompletionCommand
>;
