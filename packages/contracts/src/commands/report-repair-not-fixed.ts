import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * "It isn't fixed": a repair called finished that did not repair the vehicle
 * (#885, #764). It puts the problem back in the workshop's hands and changes
 * nothing about what the repair cost.
 *
 * Photos travel in the envelope's `sourceArtifactIds` and are always optional:
 * a phone with no camera or no signal must still be able to say it.
 */
export const reportRepairNotFixedPayload = z.strictObject({
  workOrderId: z.uuid(),
  reason: z.string().trim().min(1).max(500),
  /**
   * The answer to "can it be driven?", asked while the vehicle is on the road:
   * `true` takes it off the road, like a problem report. Left out when the
   * screen did not ask, and the problem then keeps its own answer.
   */
  safetyCritical: z.boolean().optional(),
  /** The problem to create when no problem was behind the repair; ignored otherwise. */
  newIssueId: z.uuid(),
});

export const reportRepairNotFixedCommand = z.object({
  name: z.literal("report-repair-not-fixed"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: reportRepairNotFixedPayload,
});

export type ReportRepairNotFixedPayload = z.infer<typeof reportRepairNotFixedPayload>;
export type ReportRepairNotFixedCommand = z.infer<typeof reportRepairNotFixedCommand>;
