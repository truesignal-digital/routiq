import { setTimeout as delay } from "node:timers/promises";
import {
  operatorCodeRequest,
  operatorPasswordRequest,
  operatorSetupCodeRequest,
  operatorSetupPasswordRequest,
  operatorSetupRequest,
  type ConsoleSession,
} from "@routiq/contracts/console";
import { DrizzleQueryError, sql } from "drizzle-orm";
import Fastify, { type FastifyReply } from "fastify";
import { operatorSignIn, type CodeResult } from "../auth/operators.js";
import type { Db } from "../db/client.js";
import { clearSessionCookie, guardConsoleRoutes, refuse, sessionToken, setSessionCookie } from "./access.js";

/** The largest body is a password and a link. */
const BODY_LIMIT = 8 * 1024;

/**
 * More than checking a password takes, and the least any answer takes. Without
 * it the time tells a stranger which usernames exist: only a real account has a
 * row to lock and a wrong try to count.
 */
export const PASSWORD_ANSWER_MS = 500;

export interface ConsoleServerDeps {
  db: Db;
  origin: string;
  secretKey: Buffer;
  now?: () => Date;
  logger?: boolean | object;
  passwordAnswerMs?: number;
}

/**
 * The role is checked at boot, not assumed from the address: PostgreSQL's
 * refusals protect the companies only while this process is `routiq_console`.
 */
export async function assertConsoleRole(db: Pick<Db, "execute">): Promise<void> {
  const result = await db.execute(sql`
    select current_user as name,
      rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication
        or exists (select from pg_auth_members m where m.member = r.oid) as "tooStrong"
    from pg_roles r where rolname = current_user
  `);
  const role = result.rows[0] as { name: string; tooStrong: boolean } | undefined;
  if (role?.name !== "routiq_console" || role.tooStrong) {
    throw new Error("The Console refuses to start: its database role must be routiq_console with no extra rights.");
  }
}

/** A failed query's own message repeats its parameters, which here are hashes and secrets. */
function loggable(error: unknown): { name: string; message: string; code?: string; stack?: string } {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (!(cause instanceof Error)) return { name: "Error", message: "unknown error" };
  const code = (cause as { code?: string }).code;
  return {
    name: cause.name,
    message: cause.message,
    ...(code === undefined ? {} : { code }),
    ...(cause.stack === undefined ? {} : { stack: cause.stack }),
  };
}

/** Our own staff's server (ADR-0020). It shares code with the company app's server and no route. */
export function buildConsoleServer({
  db,
  origin,
  secretKey,
  now,
  logger = true,
  passwordAnswerMs = PASSWORD_ANSWER_MS,
}: ConsoleServerDeps) {
  const app = Fastify({ logger, disableRequestLogging: true, bodyLimit: BODY_LIMIT, exposeHeadRoutes: false });
  app.removeContentTypeParser("text/plain");
  const signIn = operatorSignIn({ db, secretKey, ...(now === undefined ? {} : { now }) });

  guardConsoleRoutes(app, { origin, signIn });
  app.addHook("onReady", () => assertConsoleRole(db));

  app.addHook("onResponse", (req, reply, done) => {
    req.log.info({
      event: "console.request.completed",
      method: req.method,
      route: req.routeOptions.url,
      statusCode: reply.statusCode,
      durationMs: reply.elapsedTime,
      operatorId: req.operator?.operatorId,
    });
    done();
  });

  app.setNotFoundHandler((_req, reply) => refuse(reply, "NOT_FOUND"));
  app.setErrorHandler((error: unknown, req, reply) => {
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) return refuse(reply, "VALIDATION_FAILED");
    req.log.error({ event: "console.request.failed", error: loggable(error) });
    return refuse(reply, "INTERNAL");
  });

  function answerCode(reply: FastifyReply, result: CodeResult): FastifyReply {
    if (!result.ok) return refuse(reply, result.code, result.retryAfterSeconds);
    setSessionCookie(reply, result.token, new Date(result.session.expiresAt));
    return reply.send(result.session);
  }

  app.get("/health", { config: { consoleAccess: "public" } }, async () => {
    await db.execute(sql`select 1`);
    return { status: "ok" };
  });

  app.get("/v1/session", { config: { consoleAccess: "session" } }, async (req, reply) => {
    if (!req.operator) return refuse(reply, "SESSION_REQUIRED");
    const { username, displayName, expiresAt } = req.operator;
    return { operator: { username, displayName }, expiresAt: expiresAt.toISOString() } satisfies ConsoleSession;
  });

  app.post("/v1/sign-in/password", { config: { consoleAccess: "public" } }, async (req, reply) => {
    const input = operatorPasswordRequest.safeParse(req.body);
    if (!input.success) return refuse(reply, "VALIDATION_FAILED");
    const [result] = await Promise.all([signIn.checkPassword(input.data), delay(passwordAnswerMs)]);
    if (!result.ok) {
      req.log.warn({ event: "console.password_refused", reason: result.reason, operatorId: result.operatorId });
      return refuse(reply, "SIGN_IN_REFUSED");
    }
    return { step: result.step, expiresAt: result.expiresAt };
  });

  app.post("/v1/sign-in/code", { config: { consoleAccess: "public" } }, async (req, reply) => {
    const input = operatorCodeRequest.safeParse(req.body);
    if (!input.success) return refuse(reply, "VALIDATION_FAILED");
    return answerCode(reply, await signIn.checkCode(input.data));
  });

  // Public so that signing out of a session that already ended still clears the cookie.
  app.post("/v1/sign-out", { config: { consoleAccess: "public" } }, async (req, reply) => {
    const token = sessionToken(req);
    if (token !== undefined) await signIn.endSession(token);
    clearSessionCookie(reply);
    return reply.code(204).send();
  });

  app.post("/v1/setup/open", { config: { consoleAccess: "public" } }, async (req, reply) => {
    const input = operatorSetupRequest.safeParse(req.body);
    if (!input.success) return refuse(reply, "VALIDATION_FAILED");
    return (await signIn.openSetup(input.data.link)) ?? refuse(reply, "SETUP_LINK_INVALID");
  });

  app.post("/v1/setup/password", { config: { consoleAccess: "public" } }, async (req, reply) => {
    const input = operatorSetupPasswordRequest.safeParse(req.body);
    if (!input.success) return refuse(reply, "VALIDATION_FAILED");
    return (await signIn.setupPassword(input.data)) ?? refuse(reply, "SETUP_LINK_INVALID");
  });

  app.post("/v1/setup/code", { config: { consoleAccess: "public" } }, async (req, reply) => {
    const input = operatorSetupCodeRequest.safeParse(req.body);
    if (!input.success) return refuse(reply, "VALIDATION_FAILED");
    return answerCode(reply, await signIn.setupCode(input.data));
  });

  return app;
}
