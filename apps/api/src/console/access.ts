import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ConsoleErrorBody, ConsoleErrorCode } from "@routiq/contracts/console";
import type { z } from "zod";
import type { OperatorSignIn, SignedInOperator } from "../auth/operators.js";

/** `public` is for signing in and nothing else. */
export type ConsoleAccess = "public" | "session";

declare module "fastify" {
  interface FastifyContextConfig {
    consoleAccess?: ConsoleAccess;
    /** Every field a `session` route may answer with. What is not in it is taken out. */
    returns?: z.ZodType;
  }
  interface FastifyRequest {
    /** Null on a public route and on an unknown address. */
    operator: SignedInOperator | null;
  }
}

const STATUS: Record<ConsoleErrorCode, number> = {
  VALIDATION_FAILED: 400,
  SIGN_IN_REFUSED: 401,
  CODE_REFUSED: 401,
  STEP_EXPIRED: 401,
  SESSION_REQUIRED: 401,
  ORIGIN_REFUSED: 403,
  NOT_FOUND: 404,
  WORKSPACE_NOT_FOUND: 404,
  MODULE_ALWAYS_ON: 409,
  MODULE_STILL_REQUIRED: 409,
  MODULE_DEPENDENCY_DISABLED: 409,
  IDEMPOTENCY_KEY_REUSED: 409,
  SETUP_LINK_INVALID: 410,
  ACCOUNT_LOCKED: 423,
  ACCOUNT_CLOSED: 423,
  INTERNAL: 500,
};

export function refuse(reply: FastifyReply, code: ConsoleErrorCode, retryAfterSeconds?: number): FastifyReply {
  const body: ConsoleErrorBody = {
    error: { code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
  };
  return reply.code(STATUS[code]).send(body);
}

/** `__Host-` makes the browser refuse this name from any other host, a sibling subdomain included. */
export const SESSION_COOKIE = "__Host-routiq-console";
const COOKIE_RULES = "Path=/; HttpOnly; Secure; SameSite=Strict";

export function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
  reply.header("set-cookie", `${SESSION_COOKIE}=${token}; ${COOKIE_RULES}; Expires=${expiresAt.toUTCString()}`);
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.header("set-cookie", `${SESSION_COOKIE}=; ${COOKIE_RULES}; Max-Age=0`);
}

export function sessionToken(req: FastifyRequest): string | undefined {
  for (const pair of (req.headers.cookie ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === SESSION_COOKIE) return pair.slice(at + 1).trim() || undefined;
  }
  return undefined;
}

/**
 * Call before the first route. A route that does not say who may call it, or,
 * behind the sign-in, which fields it returns, fails the boot. Every request
 * and every answer is checked here rather than in its handler: this is the
 * Console's `defineRead` (ADR-0020), which has no company, role or branch to
 * scope by and so holds each answer to the fields it declares instead.
 */
export function guardConsoleRoutes(
  app: FastifyInstance,
  deps: { origin: string; signIn: Pick<OperatorSignIn, "readSession"> },
): void {
  app.decorateRequest("operator", null);

  app.addHook("onRoute", (route) => {
    const { consoleAccess, returns } = route.config ?? {};
    const missing = consoleAccess === undefined ? "consoleAccess" : consoleAccess === "session" && !returns ? "returns" : undefined;
    if (missing === undefined) return;
    throw new Error(`${String(route.method)} ${route.url} does not declare ${missing} (apps/api/src/console/access.ts).`);
  });

  app.addHook("onRequest", async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (req.method !== "GET" && req.headers.origin !== deps.origin) return refuse(reply, "ORIGIN_REFUSED");
    if (req.is404 || req.routeOptions.config.consoleAccess === "public") return;
    const token = sessionToken(req);
    req.operator = token === undefined ? null : await deps.signIn.readSession(token);
    if (!req.operator) return refuse(reply, "SESSION_REQUIRED");
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const { returns } = req.routeOptions.config;
    if (returns === undefined || reply.statusCode >= 400) return payload;
    return JSON.stringify(returns.parse(JSON.parse(String(payload))));
  });
}
