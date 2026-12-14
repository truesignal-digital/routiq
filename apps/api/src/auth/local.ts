import { createHash, randomBytes } from "node:crypto";
import type { LoginRequest } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { credentials, principals, sessions, workspaces } from "../db/schema.js";
import type { Db } from "../db/client.js";
import { hashPin, verifyPin } from "./pin.js";
import type { IdentityProvider, VerifiedIdentity } from "./types.js";

/** §6: sessions must survive the max plausible offline window (≥ 14 days). */
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** 5 wrong PINs lock the credential for 15 minutes; a correct login resets the counter. */
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;

/** Verified on unknown-username paths so lookup misses cost the same as a wrong PIN. */
const DUMMY_PIN_HASH = await hashPin(randomBytes(8).toString("hex"));

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The insert itself, over anything that can run one — a pool or a transaction. */
async function createSessionIn(
  executor: Pick<Db, "insert">,
  opts: { principalId: string; workspaceId: string; ttlMs?: number },
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + (opts.ttlMs ?? SESSION_TTL_MS));
  await executor.insert(sessions).values({
    principalId: opts.principalId,
    workspaceId: opts.workspaceId,
    tokenHash: hashToken(token),
    expiresAt,
  });
  return { token, expiresAt };
}

export function createSession(
  db: Db,
  opts: { principalId: string; workspaceId: string; ttlMs?: number },
) {
  return createSessionIn(db, opts);
}

export type LoginResult =
  | { ok: true; session: { token: string; expiresAt: Date }; pinChangeRequired: boolean }
  | { ok: false; code: "AUTH_INVALID_CREDENTIALS" | "AUTH_LOCKED"; retryAfterSeconds?: number };

export async function loginWithPin(db: Db, input: LoginRequest): Promise<LoginResult> {
  const [row] = await db
    .select({
      credential: credentials,
      principalDisabledAt: principals.disabledAt,
      workspaceId: workspaces.id,
    })
    .from(credentials)
    .innerJoin(workspaces, eq(credentials.workspaceId, workspaces.id))
    .innerJoin(principals, eq(credentials.principalId, principals.id))
    .where(
      and(eq(workspaces.slug, input.workspaceSlug), eq(credentials.username, input.username)),
    );

  if (!row || row.credential.disabledAt || row.principalDisabledAt) {
    await verifyPin(input.pin, DUMMY_PIN_HASH);
    return { ok: false as const, code: "AUTH_INVALID_CREDENTIALS" as const };
  }

  const now = Date.now();
  if (row.credential.lockedUntil && row.credential.lockedUntil.getTime() > now) {
    await verifyPin(input.pin, DUMMY_PIN_HASH);
    return {
      ok: false as const,
      code: "AUTH_LOCKED" as const,
      retryAfterSeconds: Math.ceil((row.credential.lockedUntil.getTime() - now) / 1000),
    };
  }

  const pinMatches = await verifyPin(input.pin, row.credential.pinHash);

  /**
   * The PIN was verified against a row read outside any transaction, and
   * `reset-member-pin` may have replaced that row since — deleting this
   * principal's sessions as it went. A session inserted afterwards would
   * outlive the reset while carrying the authority of a PIN that no longer
   * opens anything, which is exactly what resetting a forgotten or leaked PIN
   * is meant to end.
   *
   * Both failed attempts and successful logins commit under the same credential
   * row lock. Re-read the counter and lockout after PIN verification so concurrent
   * failures cannot lose increments and a correct PIN cannot clear a new lockout.
   * Hashing stays outside the transaction. `SELECT ... FOR UPDATE` closes the reset
   * window rather than narrowing it: the reset's UPDATE of that row either lands before this lock
   * is taken, in which case the re-read sees a different `pin_hash` and the
   * login fails, or it waits behind this transaction and then deletes the
   * session this one just minted. Either order leaves no session standing on
   * the old PIN.
   *
   * Lock order matches the reset command's — credential first, then sessions —
   * so the two cannot deadlock.
   */
  return db.transaction(async (tx): Promise<LoginResult> => {
    const [current] = await tx
      .select()
      .from(credentials)
      .where(eq(credentials.id, row.credential.id))
      .for("update");

    if (!current || current.disabledAt || current.pinHash !== row.credential.pinHash) {
      return { ok: false, code: "AUTH_INVALID_CREDENTIALS" };
    }

    const commitTime = Date.now();
    if (current.lockedUntil && current.lockedUntil.getTime() > commitTime) {
      return {
        ok: false,
        code: "AUTH_LOCKED",
        retryAfterSeconds: Math.ceil((current.lockedUntil.getTime() - commitTime) / 1000),
      };
    }

    if (!pinMatches) {
      const failedAttempts = current.failedAttempts + 1;
      await tx
        .update(credentials)
        .set(
          failedAttempts >= MAX_PIN_ATTEMPTS
            ? { failedAttempts: 0, lockedUntil: new Date(commitTime + PIN_LOCKOUT_MS) }
            : { failedAttempts },
        )
        .where(eq(credentials.id, current.id));
      return { ok: false, code: "AUTH_INVALID_CREDENTIALS" };
    }

    if (current.failedAttempts > 0 || current.lockedUntil) {
      await tx
        .update(credentials)
        .set({ failedAttempts: 0, lockedUntil: null })
        .where(eq(credentials.id, current.id));
    }

    const session = await createSessionIn(tx, {
      principalId: current.principalId,
      workspaceId: row.workspaceId,
    });
    return { ok: true, session, pinChangeRequired: current.pinChangeRequired };
  });
}

/** Where a member's current PIN stands when they try to change it (`change-my-pin`). */
export type CurrentPinCheck =
  | { ok: true }
  | { ok: false; code: "CURRENT_PIN_INCORRECT" }
  | { ok: false; code: "PIN_CHANGE_LOCKED"; retryAfterSeconds: number }
  | { ok: false; code: "REFERENCE_NOT_FOUND" };

/**
 * Checks a signed-in member's current PIN, counting a wrong one on the same
 * counter sign-in uses: five wrong PINs, whether typed at sign-in or in Change
 * my PIN, lock the credential for fifteen minutes. Without that, a thief holding
 * an unlocked phone could guess the PIN here without limit.
 *
 * Run it in a transaction of its own that commits (the dispatcher's `precheck`),
 * never inside the command's: a refused command rolls back, and a count written
 * there would roll back with it. Same shape as {@link loginWithPin}: the hash is
 * checked before the row lock, then the lock is taken and the row re-read, so
 * parallel wrong guesses cannot lose increments and a right one cannot get past
 * a lockout that a parallel guess just set.
 */
export async function checkCurrentPin(
  tx: Pick<Db, "select" | "update">,
  opts: { workspaceId: string; principalId: string; pin: string },
): Promise<CurrentPinCheck> {
  const own = and(eq(credentials.workspaceId, opts.workspaceId), eq(credentials.principalId, opts.principalId));
  const [seen] = await tx.select().from(credentials).where(own);
  if (!seen || seen.disabledAt) return { ok: false, code: "REFERENCE_NOT_FOUND" };

  const lockedFor = (lockedUntil: Date | null, at: number) =>
    lockedUntil && lockedUntil.getTime() > at ? Math.ceil((lockedUntil.getTime() - at) / 1000) : undefined;
  const lockedAtStart = lockedFor(seen.lockedUntil, Date.now());
  if (lockedAtStart !== undefined) {
    return { ok: false, code: "PIN_CHANGE_LOCKED", retryAfterSeconds: lockedAtStart };
  }

  const pinMatches = await verifyPin(opts.pin, seen.pinHash);

  const [current] = await tx.select().from(credentials).where(own).for("update");
  if (!current || current.disabledAt) return { ok: false, code: "REFERENCE_NOT_FOUND" };
  const commitTime = Date.now();
  const lockedNow = lockedFor(current.lockedUntil, commitTime);
  if (lockedNow !== undefined) return { ok: false, code: "PIN_CHANGE_LOCKED", retryAfterSeconds: lockedNow };
  // The PIN changed while it was being hashed: what was checked is no longer the PIN.
  if (pinMatches && current.pinHash === seen.pinHash) return { ok: true };

  const failedAttempts = current.failedAttempts + 1;
  await tx
    .update(credentials)
    .set(
      failedAttempts >= MAX_PIN_ATTEMPTS
        ? { failedAttempts: 0, lockedUntil: new Date(commitTime + PIN_LOCKOUT_MS) }
        : { failedAttempts },
    )
    .where(eq(credentials.id, current.id));
  return { ok: false, code: "CURRENT_PIN_INCORRECT" };
}

/** Local implementation of the identity seam: opaque tokens in the sessions table. */
export class LocalSessionProvider implements IdentityProvider {
  constructor(private readonly db: Db) {}

  async verifyToken(token: string): Promise<VerifiedIdentity | null> {
    const [row] = await this.db
      .select({ session: sessions, principalDisabledAt: principals.disabledAt })
      .from(sessions)
      .innerJoin(principals, eq(sessions.principalId, principals.id))
      .where(eq(sessions.tokenHash, hashToken(token)));

    if (!row || row.principalDisabledAt) return null;
    if (row.session.expiresAt.getTime() <= Date.now()) return null;
    return {
      principalId: row.session.principalId,
      workspaceId: row.session.workspaceId,
      sessionId: row.session.id,
    };
  }
}

/**
 * Sign-out on the server: the token stops opening anything at once, instead of
 * living out its 14 days on whatever device or copy still holds it. Unknown and
 * already-ended tokens are answered the same way, so the call says nothing
 * about which tokens exist and a repeated sign-out is harmless.
 */
export async function endSessionByToken(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}
