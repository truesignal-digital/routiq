import { changeMyPinPayload, ROLES, type ChangeMyPinPayload } from "@routiq/contracts";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { hashPin, verifyPin } from "../auth/pin.js";
import { commands, credentials, memberships, sessions } from "../db/schema.js";
import { appendAuditEvent, CommandError, registerCommand, type CommandContext, type Tx } from "./dispatcher.js";
import { redactSecrets } from "./redaction.js";

/** Five wrong current PINs within fifteen minutes stop PIN changes for the rest of that window. */
export const MAX_WRONG_CURRENT_PINS = 5;
export const WRONG_CURRENT_PIN_WINDOW_MS = 15 * 60 * 1000;

/**
 * How long PIN changes stay refused, in seconds, or undefined when they are open.
 *
 * A wrong current PIN refuses the command, which rolls its transaction back, so
 * a counter written on the credential would roll back with it. What survives is
 * the REJECTED receipt the dispatcher writes for every refusal, so the count is
 * taken from those. This holds a thief who has a session but not the PIN to five
 * guesses per window here, on top of the five that sign-in allows.
 */
async function lockedForSeconds(tx: Tx, ctx: CommandContext, now: number): Promise<number | undefined> {
  const recent = await tx
    .select({ at: commands.executedAt })
    .from(commands)
    .where(
      and(
        eq(commands.workspaceId, ctx.workspaceId),
        eq(commands.initiatedByPrincipalId, ctx.principalId),
        eq(commands.commandType, "change-my-pin"),
        eq(commands.failureCode, "CURRENT_PIN_INCORRECT"),
        gt(commands.executedAt, new Date(now - WRONG_CURRENT_PIN_WINDOW_MS)),
      ),
    )
    .orderBy(desc(commands.executedAt))
    .limit(MAX_WRONG_CURRENT_PINS);

  const oldestCounted = recent[MAX_WRONG_CURRENT_PINS - 1];
  if (oldestCounted === undefined) return undefined;
  // Open again once the oldest of the five leaves the window.
  return Math.max(1, Math.ceil((oldestCounted.at.getTime() + WRONG_CURRENT_PIN_WINDOW_MS - now) / 1000));
}

/**
 * A member replaces their own PIN (settings design, "Change my PIN"). Until
 * this existed only an Administrator could set a PIN, so every PIN in a
 * workspace was one an Administrator had typed, and an approval made under a
 * member's login could not show that the member made it.
 *
 * Every role may run it, on its own login only: the payload names nobody and
 * the handler reads the caller from the session. A human only, since an AI
 * principal has no PIN. Never queued offline (`queueability.ts`).
 *
 * The member's other sessions end, as they do on an Administrator's reset:
 * whoever knew the old PIN must not keep a session opened with it. The session
 * the change was made on stays, so the member is not sent back to sign in.
 */
registerCommand<ChangeMyPinPayload>({
  name: "change-my-pin",
  version: 1,
  module: "CORE",
  allowedRoles: ROLES,
  requiresHumanPrincipal: true,
  payloadSchema: changeMyPinPayload,
  branchAuthorization: { kind: "workspace" },
  // Both PINs, whatever else the body carried: the blunt redactor strips every
  // key that looks like a secret, at any depth.
  redactPayload: redactSecrets,

  async execute(tx, ctx, envelope, payload) {
    // Same lock order as sign-in and reset-member-pin: the credential first,
    // then sessions, so none of the three can deadlock another.
    const [credential] = await tx
      .select()
      .from(credentials)
      .where(and(eq(credentials.workspaceId, ctx.workspaceId), eq(credentials.principalId, ctx.principalId)))
      .for("update");
    if (!credential || credential.disabledAt) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "credential",
        referenceCode: ctx.principalId,
      });
    }

    const now = Date.now();
    const signInLockedFor =
      credential.lockedUntil && credential.lockedUntil.getTime() > now
        ? Math.ceil((credential.lockedUntil.getTime() - now) / 1000)
        : undefined;
    const retryAfterSeconds = signInLockedFor ?? (await lockedForSeconds(tx, ctx, now));
    if (retryAfterSeconds !== undefined) {
      throw new CommandError(429, "PIN_CHANGE_LOCKED", { retryAfterSeconds });
    }

    if (!(await verifyPin(payload.currentPin, credential.pinHash))) {
      throw new CommandError(422, "CURRENT_PIN_INCORRECT");
    }

    await tx
      .update(credentials)
      .set({ pinHash: await hashPin(payload.newPin), failedAttempts: 0, lockedUntil: null, pinChangeRequired: false })
      .where(eq(credentials.id, credential.id));

    const otherSessions = and(
      eq(sessions.workspaceId, ctx.workspaceId),
      eq(sessions.principalId, ctx.principalId),
      ...(ctx.sessionId === undefined ? [] : [ne(sessions.id, ctx.sessionId)]),
    );
    const ended = await tx.delete(sessions).where(otherSessions).returning({ id: sessions.id });

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "member.pin-changed",
      entityType: "membership",
      entityId: ctx.principalId,
      // That the member changed it, never to what.
      afterState: { principalId: ctx.principalId, otherSessionsEnded: ended.length },
      changedFields: ["pinHash", "failedAttempts", "lockedUntil", "pinChangeRequired"],
    });

    // Credentials carry no row version; the receipt names the membership, as reset-member-pin's does.
    const [membership] = await tx
      .select({ rowVersion: memberships.rowVersion })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, ctx.workspaceId), eq(memberships.principalId, ctx.principalId)));
    return { recordId: ctx.principalId, rowVersion: membership?.rowVersion ?? 1 };
  },
});
