import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { financialEntryPayload, fuelLitres } from "./record-financial-entry.js";

/**
 * The author's own edit of an entry still waiting for a decision (#85, level 2
 * of ADR-0008): the recording form's fields, pre-filled and sent back whole.
 * Every field replaces the stored one, so an optional field left out clears it.
 *
 * Two things stay where the entry was recorded. The branch, because the entry
 * number is drawn from its sequence and the approver's queue is scoped by it;
 * a wrong branch is a rejection and a new entry. The direction, because an
 * expense and a revenue are different commands with different approval rules;
 * the handler reads it from the stored entry.
 *
 * Strict, so a client that still sends `branchCode` hears that it is ignored
 * rather than believing it moved the entry.
 */
export const updatePendingEntryV1Payload = z.strictObject(
  financialEntryPayload.omit({ branchCode: true }).shape,
);

/**
 * v2 (#766): litres of a fuel expense, replaced like every other field. v1 has
 * no such field, so an edit sent by v1 keeps the litres already recorded while
 * the entry stays a fuel expense.
 */
export const updatePendingEntryPayload = updatePendingEntryV1Payload.extend({
  litres: fuelLitres.optional(),
});

export const updatePendingEntryCommand = z.object({
  name: z.literal("update-pending-entry"),
  version: z.literal(2),
  envelope: commandEnvelope,
  payload: updatePendingEntryPayload,
});

export const updatePendingEntryV1Command = /* @__PURE__ */ z.object({
  name: z.literal("update-pending-entry"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: updatePendingEntryV1Payload,
});

export type UpdatePendingEntryV1Payload = z.infer<typeof updatePendingEntryV1Payload>;
export type UpdatePendingEntryPayload = z.infer<typeof updatePendingEntryPayload>;
export type UpdatePendingEntryCommand = z.infer<typeof updatePendingEntryCommand>;
