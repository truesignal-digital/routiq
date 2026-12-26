import { createHash, randomBytes } from "node:crypto";
import type { LoginRequest } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import {
  credentials,
  principals,
  sessions,
  signInDevices,
  signInFailures,
  workspaces,
} from "../db/schema.js";
import type { Db } from "../db/client.js";
import { hashPin, verifyPin } from "./pin.js";
import type { IdentityProvider, VerifiedIdentity } from "./types.js";

/** §6: sessions must survive the max plausible offline window (≥ 14 days). */
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Every run of 5 wrong PINs locks for longer: 15 minutes, 1 hour, 6 hours, then
 * 24 hours each time. Waiting out a lock does not reset the count, a right PIN or
 * a reset does. There is no permanent lock: a stranger could cause one (#962).
 */
const PINS_PER_LOCK = 5;
const MINUTE_MS = 60 * 1000;
const LOCKS_MS = [15 * MINUTE_MS, 60 * MINUTE_MS, 6 * 60 * MINUTE_MS] as const;
const LONGEST_LOCK_MS = 24 * 60 * MINUTE_MS;

/**
 * Wrong sign-ins one company takes in an hour from devices it does not know,
 * whoever they named: this is what stops one PIN tried on every username.
 * Known devices neither count here nor wait, so a stranger who uses it up
 * delays new devices only.
 */
const COMPANY_FAILURES_PER_WINDOW = 30;
const COMPANY_WINDOW_MS = 60 * MINUTE_MS;

/** Verified on unknown-username paths so lookup misses cost the same as a wrong PIN. */
const DUMMY_PIN_HASH = await hashPin(randomBytes(8).toString("hex"));

function sha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The insert itself, over anything that can run one — a pool or a transaction. */
async function createSessionIn(
  executor: Pick<Db, "insert">,
  opts: { principalId: string; workspaceId: string; ttlMs?: number; signInDeviceId?: string },
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + (opts.ttlMs ?? SESSION_TTL_MS));
  await executor.insert(sessions).values({
    principalId: opts.principalId,
    workspaceId: opts.workspaceId,
    tokenHash: sha256(token),
    signInDeviceId: opts.signInDeviceId,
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

type Reader = Pick<Db, "select">;
type Writer = Pick<Db, "select" | "update">;

function secondsLeft(until: Date | null | undefined, at: number): number | undefined {
  return until && until.getTime() > at ? Math.ceil((until.getTime() - at) / 1000) : undefined;
}

/** Where a person's wrong PINs are counted: on the device they use, or on the login itself. */
type PinCount = { on: "credential" | "device"; id: string; failedAttempts: number; lockedUntil: Date | null };

async function countWrongPin(tx: Writer, count: PinCount, at: number): Promise<void> {
  const failedAttempts = count.failedAttempts + 1;
  const run = failedAttempts / PINS_PER_LOCK;
  const next = Number.isInteger(run)
    ? { failedAttempts, lockedUntil: new Date(at + (LOCKS_MS[run - 1] ?? LONGEST_LOCK_MS)) }
    : { failedAttempts };
  if (count.on === "device") await tx.update(signInDevices).set(next).where(eq(signInDevices.id, count.id));
  else await tx.update(credentials).set(next).where(eq(credentials.id, count.id));
}

async function clearPinCount(tx: Writer, count: PinCount): Promise<void> {
  if (count.failedAttempts === 0 && count.lockedUntil === null) return;
  const clear = { failedAttempts: 0, lockedUntil: null };
  if (count.on === "device") await tx.update(signInDevices).set(clear).where(eq(signInDevices.id, count.id));
  else await tx.update(credentials).set(clear).where(eq(credentials.id, count.id));
}

/**
 * Lifts the locks this person has on the devices they use. A new PIN clears
 * them with the login's own; the caller holds the credential's row lock.
 */
export async function clearDeviceLocks(
  tx: Writer,
  opts: { workspaceId: string; principalId: string },
): Promise<void> {
  await tx
    .update(signInDevices)
    .set({ failedAttempts: 0, lockedUntil: null })
    .where(and(eq(signInDevices.workspaceId, opts.workspaceId), eq(signInDevices.principalId, opts.principalId)));
}

/** Seconds a new device waits, when the company has had its wrong sign-ins for the hour. */
async function companyWait(db: Reader, workspaceId: string, at: number): Promise<number | undefined> {
  const [row] = await db.select().from(signInFailures).where(eq(signInFailures.workspaceId, workspaceId));
  if (!row || row.failures < COMPANY_FAILURES_PER_WINDOW) return undefined;
  return secondsLeft(new Date(row.windowStartedAt.getTime() + COMPANY_WINDOW_MS), at);
}

/**
 * Counts one sign-in from an unknown device and says whether it came too late.
 * The upsert holds the company's row until the caller commits, and a right PIN
 * goes through it too, so guesses sent at the same moment are taken one by one
 * and those past the limit all get the same refusal.
 */
async function countForCompany(
  db: Pick<Db, "insert">,
  workspaceId: string,
  opts: { wrong: boolean; at: number },
): Promise<number | undefined> {
  const now = new Date(opts.at);
  const expired = sql`${signInFailures.windowStartedAt} <= ${new Date(opts.at - COMPANY_WINDOW_MS).toISOString()}::timestamptz`;
  const added = opts.wrong ? 1 : 0;
  const [row] = await db
    .insert(signInFailures)
    .values({ workspaceId, failures: added, windowStartedAt: now })
    .onConflictDoUpdate({
      target: signInFailures.workspaceId,
      set: {
        failures: sql`case when ${expired} then ${added}::integer
          else least(${signInFailures.failures} + ${added}::integer, ${COMPANY_FAILURES_PER_WINDOW + 1}::integer) end`,
        windowStartedAt: sql`case when ${expired} then ${now.toISOString()}::timestamptz
          else ${signInFailures.windowStartedAt} end`,
      },
    })
    .returning();
  const before = row!.failures - added;
  if (before < COMPANY_FAILURES_PER_WINDOW) return undefined;
  return secondsLeft(new Date(row!.windowStartedAt.getTime() + COMPANY_WINDOW_MS), opts.at);
}

export type LoginResult =
  | { ok: true; session: { token: string; expiresAt: Date }; pinChangeRequired: boolean }
  | { ok: false; code: "AUTH_INVALID_CREDENTIALS" }
  | { ok: false; code: "AUTH_LOCKED" | "AUTH_TOO_MANY_ATTEMPTS"; retryAfterSeconds: number };

export async function loginWithPin(db: Db, input: LoginRequest): Promise<LoginResult> {
  const [found] = await db
    .select({ workspaceId: workspaces.id, credential: credentials, principalDisabledAt: principals.disabledAt })
    .from(workspaces)
    .leftJoin(credentials, and(eq(credentials.workspaceId, workspaces.id), eq(credentials.username, input.username)))
    .leftJoin(principals, eq(credentials.principalId, principals.id))
    .where(eq(workspaces.slug, input.workspaceSlug));

  if (!found) {
    await verifyPin(input.pin, DUMMY_PIN_HASH);
    return { ok: false, code: "AUTH_INVALID_CREDENTIALS" };
  }
  const { workspaceId } = found;
  const credential =
    found.credential && !found.credential.disabledAt && !found.principalDisabledAt ? found.credential : undefined;

  const keyHash = input.deviceKey === undefined ? undefined : sha256(input.deviceKey);
  const [device] =
    credential === undefined || keyHash === undefined
      ? []
      : await db
          .select()
          .from(signInDevices)
          .where(
            and(
              eq(signInDevices.workspaceId, workspaceId),
              eq(signInDevices.principalId, credential.principalId),
              eq(signInDevices.keyHash, keyHash),
            ),
          );

  const now = Date.now();
  // Before the person's own lock, so a refused new device learns nothing about the username.
  const waiting = device ? undefined : await companyWait(db, workspaceId, now);
  if (waiting !== undefined) return { ok: false, code: "AUTH_TOO_MANY_ATTEMPTS", retryAfterSeconds: waiting };

  if (credential === undefined) {
    await verifyPin(input.pin, DUMMY_PIN_HASH);
    const tooLate = await countForCompany(db, workspaceId, { wrong: true, at: Date.now() });
    return tooLate === undefined
      ? { ok: false, code: "AUTH_INVALID_CREDENTIALS" }
      : { ok: false, code: "AUTH_TOO_MANY_ATTEMPTS", retryAfterSeconds: tooLate };
  }

  const locked = secondsLeft((device ?? credential).lockedUntil, now);
  if (locked !== undefined) {
    await verifyPin(input.pin, DUMMY_PIN_HASH);
    return { ok: false, code: "AUTH_LOCKED", retryAfterSeconds: locked };
  }

  const pinMatches = await verifyPin(input.pin, credential.pinHash);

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
   * Lock order matches the reset command's — credential first, then devices, the
   * company's count and sessions — so the two cannot deadlock.
   */
  return db.transaction(async (tx): Promise<LoginResult> => {
    const [current] = await tx
      .select()
      .from(credentials)
      .where(eq(credentials.id, credential.id))
      .for("update");

    if (!current || current.disabledAt || current.pinHash !== credential.pinHash) {
      return { ok: false, code: "AUTH_INVALID_CREDENTIALS" };
    }
    const count = await lockPinCount(tx, current, device?.id);

    const commitTime = Date.now();
    const lockedNow = secondsLeft(count.lockedUntil, commitTime);
    if (lockedNow !== undefined) return { ok: false, code: "AUTH_LOCKED", retryAfterSeconds: lockedNow };

    if (!device) {
      const tooLate = await countForCompany(tx, workspaceId, { wrong: !pinMatches, at: commitTime });
      if (tooLate !== undefined) return { ok: false, code: "AUTH_TOO_MANY_ATTEMPTS", retryAfterSeconds: tooLate };
    }

    if (!pinMatches) {
      await countWrongPin(tx, count, commitTime);
      return { ok: false, code: "AUTH_INVALID_CREDENTIALS" };
    }
    await clearPinCount(tx, count);

    const signInDeviceId =
      device?.id ??
      (keyHash === undefined
        ? undefined
        : await rememberDevice(tx, { workspaceId, principalId: current.principalId, keyHash }));
    const session = await createSessionIn(tx, {
      principalId: current.principalId,
      workspaceId,
      ...(signInDeviceId === undefined ? {} : { signInDeviceId }),
    });
    return { ok: true, session, pinChangeRequired: current.pinChangeRequired };
  });
}

/** The count that applies, read under a row lock. The caller already holds the credential's. */
async function lockPinCount(
  tx: Reader,
  credential: typeof credentials.$inferSelect,
  deviceId: string | null | undefined,
): Promise<PinCount> {
  if (deviceId) {
    const [device] = await tx.select().from(signInDevices).where(eq(signInDevices.id, deviceId)).for("update");
    if (device) return { on: "device", ...device };
  }
  return { on: "credential", ...credential };
}

/** Two first sign-ins from one device at once must end up on one row. */
async function rememberDevice(
  tx: Pick<Db, "insert">,
  values: { workspaceId: string; principalId: string; keyHash: string },
): Promise<string> {
  const [device] = await tx
    .insert(signInDevices)
    .values(values)
    .onConflictDoUpdate({
      target: [signInDevices.workspaceId, signInDevices.principalId, signInDevices.keyHash],
      set: { keyHash: values.keyHash },
    })
    .returning({ id: signInDevices.id });
  return device!.id;
}

/** Where a member's current PIN stands when they try to change it (`change-my-pin`). */
export type CurrentPinCheck =
  | { ok: true }
  | { ok: false; code: "CURRENT_PIN_INCORRECT" }
  | { ok: false; code: "PIN_CHANGE_LOCKED"; retryAfterSeconds: number }
  | { ok: false; code: "REFERENCE_NOT_FOUND" };

/**
 * Checks a signed-in member's current PIN, counting a wrong one where sign-in on
 * this device counts it: five wrong PINs, whether typed at sign-in or in Change
 * my PIN, lock it there. Without that, a thief holding an unlocked phone could
 * guess the PIN here without limit; and because the count is the device's own, a
 * stranger guessing elsewhere cannot stop the member from changing it.
 *
 * Run it in a transaction of its own that commits (the dispatcher's `precheck`),
 * never inside the command's: a refused command rolls back, and a count written
 * there would roll back with it. Same shape as {@link loginWithPin}: the hash is
 * checked before the row lock, then the lock is taken and the row re-read, so
 * parallel wrong guesses cannot lose increments and a right one cannot get past
 * a lockout that a parallel guess just set.
 */
export async function checkCurrentPin(
  tx: Writer,
  opts: { workspaceId: string; principalId: string; sessionId: string | undefined; pin: string },
): Promise<CurrentPinCheck> {
  const own = and(eq(credentials.workspaceId, opts.workspaceId), eq(credentials.principalId, opts.principalId));
  const [seen] = await tx.select().from(credentials).where(own);
  if (!seen || seen.disabledAt) return { ok: false, code: "REFERENCE_NOT_FOUND" };

  const lockedAtStart = await pinLockedFor(tx, opts);
  if (lockedAtStart !== undefined) {
    return { ok: false, code: "PIN_CHANGE_LOCKED", retryAfterSeconds: lockedAtStart };
  }

  const pinMatches = await verifyPin(opts.pin, seen.pinHash);

  const [current] = await tx.select().from(credentials).where(own).for("update");
  if (!current || current.disabledAt) return { ok: false, code: "REFERENCE_NOT_FOUND" };
  const count = await lockPinCount(tx, current, await deviceOfSession(tx, opts));
  const commitTime = Date.now();
  const lockedNow = secondsLeft(count.lockedUntil, commitTime);
  if (lockedNow !== undefined) return { ok: false, code: "PIN_CHANGE_LOCKED", retryAfterSeconds: lockedNow };
  // The PIN changed while it was being hashed: what was checked is no longer the PIN.
  if (pinMatches && current.pinHash === seen.pinHash) return { ok: true };

  await countWrongPin(tx, count, commitTime);
  return { ok: false, code: "CURRENT_PIN_INCORRECT" };
}

/** Seconds a signed-in member's PIN is still locked on the device they use, if it is. */
export async function pinLockedFor(
  tx: Reader,
  opts: { workspaceId: string; principalId: string; sessionId: string | undefined },
): Promise<number | undefined> {
  const deviceId = await deviceOfSession(tx, opts);
  const [row] = deviceId
    ? await tx
        .select({ lockedUntil: signInDevices.lockedUntil })
        .from(signInDevices)
        .where(eq(signInDevices.id, deviceId))
    : await tx
        .select({ lockedUntil: credentials.lockedUntil })
        .from(credentials)
        .where(and(eq(credentials.workspaceId, opts.workspaceId), eq(credentials.principalId, opts.principalId)));
  return secondsLeft(row?.lockedUntil, Date.now());
}

async function deviceOfSession(
  tx: Reader,
  opts: { workspaceId: string; principalId: string; sessionId: string | undefined },
): Promise<string | null> {
  if (opts.sessionId === undefined) return null;
  const [session] = await tx
    .select({ deviceId: sessions.signInDeviceId })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, opts.sessionId),
        eq(sessions.workspaceId, opts.workspaceId),
        eq(sessions.principalId, opts.principalId),
      ),
    );
  return session?.deviceId ?? null;
}

/** Local implementation of the identity seam: opaque tokens in the sessions table. */
export class LocalSessionProvider implements IdentityProvider {
  constructor(private readonly db: Db) {}

  async verifyToken(token: string): Promise<VerifiedIdentity | null> {
    const [row] = await this.db
      .select({ session: sessions, principalDisabledAt: principals.disabledAt })
      .from(sessions)
      .innerJoin(principals, eq(sessions.principalId, principals.id))
      .where(eq(sessions.tokenHash, sha256(token)));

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
  await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
}
