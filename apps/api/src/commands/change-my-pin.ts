import { changeMyPinPayload, ROLES, type ChangeMyPinPayload } from "@routiq/contracts";
import { and, eq, ne } from "drizzle-orm";
import { checkCurrentPin, clearDeviceLocks, pinLockedFor } from "../auth/local.js";
import { hashPin, verifyPin } from "../auth/pin.js";
import { credentials, memberships, sessions } from "../db/schema.js";
import { appendAuditEvent, CommandError, registerCommand } from "./dispatcher.js";
import { redactSecrets } from "./redaction.js";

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

  // The guess is counted in a transaction that commits, where sign-in on this
  // device counts it: a refusal from `execute` rolls back, so a count kept there would not
  // survive it, and parallel guesses would each see a clean slate.
  async precheck(tx, ctx, payload) {
    const check = await checkCurrentPin(tx, {
      workspaceId: ctx.workspaceId,
      principalId: ctx.principalId,
      sessionId: ctx.sessionId,
      pin: payload.currentPin,
    });
    if (check.ok) return undefined;
    switch (check.code) {
      case "CURRENT_PIN_INCORRECT":
        return new CommandError(422, "CURRENT_PIN_INCORRECT");
      case "PIN_CHANGE_LOCKED":
        return new CommandError(429, "PIN_CHANGE_LOCKED", { retryAfterSeconds: check.retryAfterSeconds });
      case "REFERENCE_NOT_FOUND":
        return new CommandError(422, "REFERENCE_NOT_FOUND", {
          referenceType: "credential",
          referenceCode: ctx.principalId,
        });
    }
  },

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

    // Checked again under this transaction's lock: the precheck committed
    // before it, and a parallel guess or reset may have landed in between.
    const lockedFor = await pinLockedFor(tx, {
      workspaceId: ctx.workspaceId,
      principalId: ctx.principalId,
      sessionId: ctx.sessionId,
    });
    if (lockedFor !== undefined) {
      throw new CommandError(429, "PIN_CHANGE_LOCKED", { retryAfterSeconds: lockedFor });
    }
    if (!(await verifyPin(payload.currentPin, credential.pinHash))) {
      throw new CommandError(422, "CURRENT_PIN_INCORRECT");
    }

    await tx
      .update(credentials)
      .set({ pinHash: await hashPin(payload.newPin), failedAttempts: 0, lockedUntil: null, pinChangeRequired: false })
      .where(eq(credentials.id, credential.id));
    await clearDeviceLocks(tx, ctx);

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
