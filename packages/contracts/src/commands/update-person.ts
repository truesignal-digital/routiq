import { z } from "zod";
import { commandEnvelope } from "../envelope.js";
import { personRole } from "./register-person.js";

/**
 * Corrects what `register-person` recorded (#887). Only the fields that change
 * are sent; null clears one that may be empty. Trips, pay and stock movements
 * name the person by id, so nothing already recorded changes. The login link
 * keeps its own commands.
 */
export const updatePersonPayload = z
  .strictObject({
    personId: z.uuid(),
    displayName: z.string().trim().min(1).max(120).optional(),
    /** The branch the person now belongs to: the caller must reach it and the one they leave. */
    branchCode: z.string().min(1).optional(),
    personCode: z.string().trim().min(1).max(40).nullable().optional(),
    phone: z.string().trim().min(1).max(40).nullable().optional(),
    defaultRole: personRole.nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine(({ personId: _personId, ...changes }) => Object.values(changes).some((value) => value !== undefined), {
    message: "at least one field must change",
  });

export const updatePersonCommand = z.strictObject({
  name: z.literal("update-person"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: updatePersonPayload,
});

export type UpdatePersonPayload = z.infer<typeof updatePersonPayload>;
