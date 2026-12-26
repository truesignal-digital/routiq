import { z } from "zod";

/** The company code people type to sign in, as provisioning accepts it and a vehicle's printed code carries it. */
export const workspaceSlug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Slug must be lowercase alphanumeric with hyphens, no leading/trailing hyphens");

/** Username/PIN login for admin-provisioned users — no email flow (§6a guard 1). */
export const loginRequest = z.object({
  workspaceSlug: z.string().min(1).max(80),
  username: z.string().min(1).max(80),
  pin: z.string().min(4).max(64),
});

export type LoginRequest = z.infer<typeof loginRequest>;

export const loginResponse = z.object({
  token: z.string().min(1),
  expiresAt: z.iso.datetime({ offset: true }),
  /**
   * The PIN was set by someone else (provisioning, add-member, reset-member-pin):
   * the app asks for a new one before anything else, and the API refuses every
   * route but `/v1/me` and `change-my-pin` with PIN_CHANGE_REQUIRED until then.
   * Optional so an older server's answer still parses.
   */
  pinChangeRequired: z.boolean().optional(),
});

export type LoginResponse = z.infer<typeof loginResponse>;
