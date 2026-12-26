import { createHash, randomBytes } from "node:crypto";
import {
  operatorUsername,
  type ConsoleErrorCode,
  type ConsoleSession,
  type OperatorPasswordResponse,
  type OperatorSetupPasswordResponse,
  type OperatorSetupResponse,
} from "@routiq/contracts/console";
import { and, eq, gt, isNotNull, isNull, lte } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  OPERATOR_EVENT_KINDS,
  operatorChallenges,
  operatorEvents,
  operators,
  operatorSessions,
  principals,
} from "../db/schema.js";
import { hashPin, verifyPin } from "./pin.js";
import { base32, matchTotp, newTotpSecret, openSecret, otpauthUri, sealSecret } from "./totp.js";

/**
 * Our own staff's accounts and sign-in (ADR-0020), and the only file that writes
 * the `platform` schema. It also adds and disables the `principals` row behind
 * each account. A receipt belongs to a company and these belong to none, so none
 * of it is a command (ADR-0006).
 */
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const STEP_TTL_MS = 5 * MINUTE_MS;
const SESSION_TTL_MS = 8 * 60 * MINUTE_MS;
const SETUP_LINK_TTL_MS = 60 * MINUTE_MS;

const FAILURES_IN_A_ROW = 5;
const LOCK_MS = 15 * MINUTE_MS;
/** Trying a code takes the right password, so this many wrong ones mean it is probably stolen. */
const WRONG_CODES = 15;
const WRONG_CODES_WINDOW_MS = 30 * DAY_MS;

/** Checked when the username is unknown, so the server works as hard as for a wrong password. */
const UNKNOWN_USERNAME_HASH = await hashPin(randomBytes(16).toString("hex"));

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Operator = typeof operators.$inferSelect;
type EventKind = (typeof OPERATOR_EVENT_KINDS)[number];

/** The person a Console request acts for. */
export interface SignedInOperator {
  operatorId: string;
  principalId: string;
  username: string;
  displayName: string;
  expiresAt: Date;
}

export interface OpenedSession {
  token: string;
  session: ConsoleSession;
}

export interface Refusal {
  ok: false;
  code: ConsoleErrorCode;
  retryAfterSeconds?: number;
}

/** `reason` is for our own server log. The answer to the browser never tells the cases apart. */
export type PasswordResult =
  | ({ ok: true } & OperatorPasswordResponse)
  | { ok: false; reason: "UNKNOWN" | "WRONG" | "LOCKED" | "CLOSED"; operatorId?: string };

export type CodeResult = ({ ok: true; operatorId: string } & OpenedSession) | Refusal;

export interface OperatorSignIn {
  checkPassword(input: { username: string; password: string }): Promise<PasswordResult>;
  checkCode(input: { step: string; code: string }): Promise<CodeResult>;
  readSession(token: string): Promise<SignedInOperator | null>;
  endSession(token: string): Promise<void>;
  openSetup(link: string): Promise<OperatorSetupResponse | null>;
  setupPassword(input: { link: string; password: string }): Promise<OperatorSetupPasswordResponse | null>;
  setupCode(input: { link: string; code: string }): Promise<CodeResult>;
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function after(at: Date, ms: number): Date {
  return new Date(at.getTime() + ms);
}

async function lockOperator(tx: Tx, id: string): Promise<Operator> {
  const [operator] = await tx.select().from(operators).where(eq(operators.id, id)).for("update");
  if (!operator) throw new Error(`Operator ${id} is gone`);
  return operator;
}

async function logEvent(tx: Tx, operatorId: string, kind: EventKind, at: Date): Promise<void> {
  await tx.insert(operatorEvents).values({ operatorId, kind, occurredAt: at });
}

function lockedSeconds(operator: Pick<Operator, "lockedUntil">, at: Date): number {
  return operator.lockedUntil ? Math.ceil((operator.lockedUntil.getTime() - at.getTime()) / 1000) : 0;
}

/** Counts one wrong password or code and returns how the account now stands. */
async function countFailure(
  tx: Tx,
  operator: Operator,
  kind: "PASSWORD_REFUSED" | "CODE_REFUSED",
  at: Date,
): Promise<Pick<Operator, "lockedUntil" | "closedAt">> {
  const failures = operator.failedAttempts + 1;
  const locks = failures >= FAILURES_IN_A_ROW;
  const windowStart = after(at, -WRONG_CODES_WINDOW_MS);
  const wrongCodesAt =
    kind === "CODE_REFUSED"
      ? [...operator.wrongCodesAt.filter((when) => when > windowStart), at]
      : operator.wrongCodesAt;
  const closes = kind === "CODE_REFUSED" && wrongCodesAt.length >= WRONG_CODES;
  const next = {
    failedAttempts: locks ? 0 : failures,
    lockedUntil: locks ? after(at, LOCK_MS) : operator.lockedUntil,
    wrongCodesAt,
    closedAt: closes ? at : operator.closedAt,
  };
  await tx.update(operators).set(next).where(eq(operators.id, operator.id));
  await logEvent(tx, operator.id, kind, at);
  if (locks) await logEvent(tx, operator.id, "ACCOUNT_LOCKED", at);
  if (closes) await logEvent(tx, operator.id, "ACCOUNT_CLOSED", at);
  return next;
}

/** Null when the account can be tried. */
function barred(operator: Pick<Operator, "lockedUntil" | "closedAt">, at: Date): Refusal | null {
  if (operator.closedAt) return { ok: false, code: "ACCOUNT_CLOSED" };
  const seconds = lockedSeconds(operator, at);
  return seconds > 0 ? { ok: false, code: "ACCOUNT_LOCKED", retryAfterSeconds: seconds } : null;
}

async function openSession(tx: Tx, operator: Operator, at: Date): Promise<OpenedSession> {
  const token = newToken();
  const expiresAt = after(at, SESSION_TTL_MS);
  await tx
    .insert(operatorSessions)
    .values({ operatorId: operator.id, tokenHash: hashToken(token), createdAt: at, expiresAt });
  await logEvent(tx, operator.id, "SIGNED_IN", at);
  return {
    token,
    session: {
      operator: { username: operator.username, displayName: operator.displayName },
      expiresAt: expiresAt.toISOString(),
    },
  };
}

/**
 * Sign-in as the Console's server runs it, over the `routiq_console` connection.
 *
 * Every step that counts a try or opens a session holds the account's row, so
 * two tries at once cannot both spend one code, lose a count, or outlive a reset.
 * Hashing stays outside the transaction; the hash is compared again under the lock.
 */
export function operatorSignIn(deps: { db: Db; secretKey: Buffer; now?: () => Date }): OperatorSignIn {
  const { db, secretKey, now = () => new Date() } = deps;

  async function findBySetupLink(source: Pick<Tx, "select">, link: string): Promise<Operator | undefined> {
    const [operator] = await source
      .select()
      .from(operators)
      .where(
        and(
          eq(operators.setupTokenHash, hashToken(link)),
          gt(operators.setupExpiresAt, now()),
          isNull(operators.activatedAt),
          isNull(operators.disabledAt),
        ),
      );
    return operator;
  }

  /** The account behind a link, locked, once it is sure that the link still opens it. */
  async function lockBySetupLink(tx: Tx, link: string): Promise<Operator | undefined> {
    const found = await findBySetupLink(tx, link);
    if (!found) return undefined;
    await lockOperator(tx, found.id);
    return findBySetupLink(tx, link);
  }

  return {
    async checkPassword({ username, password }) {
      const [found] = await db
        .select({ id: operators.id, passwordHash: operators.passwordHash })
        .from(operators)
        .where(and(eq(operators.username, username), isNull(operators.disabledAt)));
      const matches = await verifyPin(password.normalize("NFKC"), found?.passwordHash ?? UNKNOWN_USERNAME_HASH);
      if (!found) return { ok: false, reason: "UNKNOWN" };

      return db.transaction(async (tx): Promise<PasswordResult> => {
        const operator = await lockOperator(tx, found.id);
        const at = now();
        const refused = (reason: "UNKNOWN" | "WRONG" | "LOCKED" | "CLOSED"): PasswordResult => ({
          ok: false,
          reason,
          operatorId: operator.id,
        });
        if (operator.disabledAt || !operator.activatedAt) return refused("UNKNOWN");
        if (operator.passwordHash !== found.passwordHash) return refused("WRONG");
        const bar = barred(operator, at);
        if (bar) return refused(bar.code === "ACCOUNT_CLOSED" ? "CLOSED" : "LOCKED");
        if (!matches) {
          await countFailure(tx, operator, "PASSWORD_REFUSED", at);
          return refused("WRONG");
        }

        const step = newToken();
        const expiresAt = after(at, STEP_TTL_MS);
        await tx
          .delete(operatorChallenges)
          .where(and(eq(operatorChallenges.operatorId, operator.id), lte(operatorChallenges.expiresAt, at)));
        await tx
          .insert(operatorChallenges)
          .values({ operatorId: operator.id, tokenHash: hashToken(step), expiresAt });
        return { ok: true, step, expiresAt: expiresAt.toISOString() };
      });
    },

    async checkCode({ step, code }) {
      const [challenge] = await db
        .select({ id: operatorChallenges.id, operatorId: operatorChallenges.operatorId })
        .from(operatorChallenges)
        .where(eq(operatorChallenges.tokenHash, hashToken(step)));
      if (!challenge) return { ok: false, code: "STEP_EXPIRED" };

      return db.transaction(async (tx): Promise<CodeResult> => {
        const operator = await lockOperator(tx, challenge.operatorId);
        const at = now();
        // Another request may have used the step, or a reset removed it, while this one waited.
        const [live] = await tx
          .select({ id: operatorChallenges.id })
          .from(operatorChallenges)
          .where(and(eq(operatorChallenges.id, challenge.id), gt(operatorChallenges.expiresAt, at)));
        if (!live || operator.disabledAt || !operator.activatedAt || !operator.totpSecret) {
          return { ok: false, code: "STEP_EXPIRED" };
        }
        const bar = barred(operator, at);
        if (bar) return bar;

        const secret = openSecret(secretKey, operator.id, operator.totpSecret);
        const matched = matchTotp(secret, code, at, operator.totpLastStep);
        if (matched === null) {
          const standing = await countFailure(tx, operator, "CODE_REFUSED", at);
          return barred(standing, at) ?? { ok: false, code: "CODE_REFUSED" };
        }

        await tx
          .update(operators)
          .set({ totpLastStep: matched, failedAttempts: 0, lockedUntil: null })
          .where(eq(operators.id, operator.id));
        await tx.delete(operatorChallenges).where(eq(operatorChallenges.id, challenge.id));
        return { ok: true, operatorId: operator.id, ...(await openSession(tx, operator, at)) };
      });
    },

    async readSession(token) {
      const [row] = await db
        .select({
          operatorId: operators.id,
          principalId: operators.principalId,
          username: operators.username,
          displayName: operators.displayName,
          expiresAt: operatorSessions.expiresAt,
        })
        .from(operatorSessions)
        .innerJoin(operators, eq(operators.id, operatorSessions.operatorId))
        .where(
          and(
            eq(operatorSessions.tokenHash, hashToken(token)),
            isNull(operatorSessions.endedAt),
            gt(operatorSessions.expiresAt, now()),
            isNotNull(operators.activatedAt),
            isNull(operators.disabledAt),
          ),
        );
      return row ?? null;
    },

    async endSession(token) {
      await db.transaction(async (tx) => {
        const at = now();
        const [ended] = await tx
          .update(operatorSessions)
          .set({ endedAt: at })
          .where(and(eq(operatorSessions.tokenHash, hashToken(token)), isNull(operatorSessions.endedAt)))
          .returning({ operatorId: operatorSessions.operatorId });
        if (ended) await logEvent(tx, ended.operatorId, "SIGNED_OUT", at);
      });
    },

    async openSetup(link) {
      const operator = await findBySetupLink(db, link);
      if (!operator?.setupExpiresAt) return null;
      return {
        username: operator.username,
        displayName: operator.displayName,
        expiresAt: operator.setupExpiresAt.toISOString(),
      };
    },

    async setupPassword({ link, password }) {
      if (!(await findBySetupLink(db, link))) return null;
      const passwordHash = await hashPin(password.normalize("NFKC"));
      const secret = newTotpSecret();
      return db.transaction(async (tx) => {
        const operator = await lockBySetupLink(tx, link);
        if (!operator) return null;
        await tx
          .update(operators)
          .set({ passwordHash, totpSecret: sealSecret(secretKey, operator.id, secret), totpLastStep: null })
          .where(eq(operators.id, operator.id));
        return { secret: base32(secret), otpauthUri: otpauthUri(operator.username, secret) };
      });
    },

    async setupCode({ link, code }) {
      return db.transaction(async (tx): Promise<CodeResult> => {
        const operator = await lockBySetupLink(tx, link);
        if (!operator) return { ok: false, code: "SETUP_LINK_INVALID" };
        const at = now();
        const matched =
          operator.passwordHash && operator.totpSecret
            ? matchTotp(openSecret(secretKey, operator.id, operator.totpSecret), code, at, null)
            : null;
        // Not counted: whoever holds the link can already choose the password and the phone.
        if (matched === null) return { ok: false, code: "CODE_REFUSED" };

        await tx
          .update(operators)
          .set({ activatedAt: at, totpLastStep: matched, setupTokenHash: null, setupExpiresAt: null })
          .where(eq(operators.id, operator.id));
        await logEvent(tx, operator.id, "SETUP_COMPLETED", at);
        return { ok: true, operatorId: operator.id, ...(await openSession(tx, operator, at)) };
      });
    },
  };
}

/** A refusal the command line prints as it is. */
export class OperatorAccountError extends Error {}

export interface SetupLink {
  username: string;
  link: string;
  expiresAt: Date;
}

async function lockByUsername(tx: Tx, username: string): Promise<Operator> {
  const [operator] = await tx
    .select()
    .from(operators)
    .where(and(eq(operators.username, username), isNull(operators.disabledAt)))
    .for("update");
  if (!operator) throw new OperatorAccountError(`No open account named "${username}".`);
  return operator;
}

async function endEverything(tx: Tx, operatorId: string, at: Date): Promise<void> {
  await tx
    .update(operatorSessions)
    .set({ endedAt: at })
    .where(and(eq(operatorSessions.operatorId, operatorId), isNull(operatorSessions.endedAt)));
  await tx.delete(operatorChallenges).where(eq(operatorChallenges.operatorId, operatorId));
}

/** The three below run on the server's command line, over the owner's connection. */
export async function createOperatorAccount(
  db: Db,
  input: { username: string; displayName: string },
  now: Date = new Date(),
): Promise<SetupLink> {
  const username = operatorUsername.safeParse(input.username);
  if (!username.success) {
    throw new OperatorAccountError(
      "A username is 2 to 31 characters: small letters, digits, dots and hyphens, starting with a letter.",
    );
  }
  const displayName = input.displayName.trim();
  if (!displayName) throw new OperatorAccountError("The person's name is missing.");

  return db.transaction(async (tx) => {
    const [taken] = await tx
      .select({ id: operators.id })
      .from(operators)
      .where(and(eq(operators.username, username.data), isNull(operators.disabledAt)));
    if (taken) throw new OperatorAccountError(`An account named "${username.data}" already exists.`);

    const [principal] = await tx
      .insert(principals)
      .values({ principalType: "VENDOR_OPERATOR", displayName })
      .returning({ id: principals.id });
    const link = newToken();
    const expiresAt = after(now, SETUP_LINK_TTL_MS);
    const [operator] = await tx
      .insert(operators)
      .values({
        principalId: principal!.id,
        username: username.data,
        displayName,
        setupTokenHash: hashToken(link),
        setupExpiresAt: expiresAt,
        createdAt: now,
      })
      .returning({ id: operators.id });
    await logEvent(tx, operator!.id, "ACCOUNT_CREATED", now);
    return { username: username.data, link, expiresAt };
  });
}

/** Ends the old password, authenticator and sessions at once. Also reopens a closed account. */
export async function resetOperatorAccount(db: Db, username: string, now: Date = new Date()): Promise<SetupLink> {
  return db.transaction(async (tx) => {
    const operator = await lockByUsername(tx, username);
    const link = newToken();
    const expiresAt = after(now, SETUP_LINK_TTL_MS);
    await tx
      .update(operators)
      .set({
        activatedAt: null,
        passwordHash: null,
        totpSecret: null,
        totpLastStep: null,
        failedAttempts: 0,
        lockedUntil: null,
        wrongCodesAt: [],
        closedAt: null,
        setupTokenHash: hashToken(link),
        setupExpiresAt: expiresAt,
      })
      .where(eq(operators.id, operator.id));
    await endEverything(tx, operator.id, now);
    await logEvent(tx, operator.id, "ACCOUNT_RESET", now);
    return { username: operator.username, link, expiresAt };
  });
}

/** For good: someone who comes back gets a new account, so old changes keep their author. */
export async function disableOperatorAccount(db: Db, username: string, now: Date = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const operator = await lockByUsername(tx, username);
    await tx
      .update(operators)
      .set({ disabledAt: now, setupTokenHash: null, setupExpiresAt: null })
      .where(eq(operators.id, operator.id));
    await tx.update(principals).set({ disabledAt: now }).where(eq(principals.id, operator.principalId));
    await endEverything(tx, operator.id, now);
    await logEvent(tx, operator.id, "ACCOUNT_DISABLED", now);
  });
}
