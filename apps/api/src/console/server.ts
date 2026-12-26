import { setTimeout as delay } from "node:timers/promises";
import {
  consoleChangeList,
  consoleCommand,
  consoleCommandName,
  consoleCommandResult,
  consolePageQuery,
  consoleSession,
  consoleWorkspace,
  consoleWorkspaceList,
  operatorCodeRequest,
  operatorPasswordRequest,
  operatorSetupCodeRequest,
  operatorSetupPasswordRequest,
  operatorSetupRequest,
  type ConsoleCommandResult,
  type ConsoleErrorCode,
  type ConsoleSession,
} from "@routiq/contracts/console";
import { DrizzleQueryError, sql } from "drizzle-orm";
import Fastify, { type FastifyReply } from "fastify";
import { operatorSignIn, type CodeResult } from "../auth/operators.js";
import { dispatchCommand } from "../commands/dispatcher.js";
import "../commands/module-toggle.js";
import type { Db } from "../db/client.js";
import { platformDb } from "../db/platform.js";
import { listChanges, listWorkspaces, readWorkspace } from "../reads/platform-tenants.js";
import { clearSessionCookie, guardConsoleRoutes, refuse, sessionToken, setSessionCookie } from "./access.js";

/** The largest body is a module change with its reason, or a password and a link. */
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

/** The dispatcher's refusals a person can act on. Anything else is our fault, and answered so. */
const COMMAND_REFUSALS: Partial<Record<string, ConsoleErrorCode>> = {
  VALIDATION_FAILED: "VALIDATION_FAILED",
  REFERENCE_NOT_FOUND: "WORKSPACE_NOT_FOUND",
  MODULE_ALWAYS_ON: "MODULE_ALWAYS_ON",
  MODULE_STILL_REQUIRED: "MODULE_STILL_REQUIRED",
  MODULE_DEPENDENCY_DISABLED: "MODULE_DEPENDENCY_DISABLED",
  IDEMPOTENCY_KEY_REUSED: "IDEMPOTENCY_KEY_REUSED",
};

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

  app.get("/v1/session", { config: { consoleAccess: "session", returns: consoleSession } }, async (req, reply) => {
    if (!req.operator) return refuse(reply, "SESSION_REQUIRED");
    const { username, displayName, expiresAt } = req.operator;
    return { operator: { username, displayName }, expiresAt: expiresAt.toISOString() } satisfies ConsoleSession;
  });

  app.get("/v1/workspaces", { config: { consoleAccess: "session", returns: consoleWorkspaceList } }, async (req, reply) => {
    const query = consolePageQuery.safeParse(req.query);
    if (!query.success) return refuse(reply, "VALIDATION_FAILED");
    return (await listWorkspaces(db, query.data.cursor)) ?? refuse(reply, "VALIDATION_FAILED");
  });

  app.get<{ Params: { slug: string } }>(
    "/v1/workspaces/:slug",
    { config: { consoleAccess: "session", returns: consoleWorkspace } },
    async (req, reply) => (await readWorkspace(db, req.params.slug)) ?? refuse(reply, "WORKSPACE_NOT_FOUND"),
  );

  app.get<{ Params: { slug: string } }>(
    "/v1/workspaces/:slug/changes",
    { config: { consoleAccess: "session", returns: consoleChangeList } },
    async (req, reply) => {
      const query = consolePageQuery.safeParse(req.query);
      if (!query.success) return refuse(reply, "VALIDATION_FAILED");
      const changes = await listChanges(db, req.params.slug, query.data.cursor);
      if (changes === "UNKNOWN_WORKSPACE") return refuse(reply, "WORKSPACE_NOT_FOUND");
      return changes === "BAD_CURSOR" ? refuse(reply, "VALIDATION_FAILED") : changes;
    },
  );

  app.post<{ Params: { name: string } }>(
    "/v1/commands/:name",
    { config: { consoleAccess: "session", returns: consoleCommandResult } },
    async (req, reply) => {
      if (!req.operator) return refuse(reply, "SESSION_REQUIRED");
      const name = consoleCommandName.safeParse(req.params.name);
      const command = consoleCommand.safeParse(req.body);
      if (!name.success || !command.success) return refuse(reply, "VALIDATION_FAILED");

      const { principalId, displayName } = req.operator;
      const { body } = await dispatchCommand(
        platformDb(db),
        { kind: "platform", principalId, principalType: "VENDOR_OPERATOR", displayName },
        { name: name.data, ...command.data },
        { error: ({ err, ...rest }: { err?: unknown }) => req.log.error({ ...rest, error: loggable(err) }) },
      );
      if (!("error" in body)) return { commandId: body.commandId } satisfies ConsoleCommandResult;
      const refusal = COMMAND_REFUSALS[body.error.code];
      if (refusal !== undefined) return refuse(reply, refusal);
      req.log.error({ event: "console.command_failed", code: body.error.code });
      return refuse(reply, "INTERNAL");
    },
  );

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
