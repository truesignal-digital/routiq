import type { AuthErrorCode } from "@routiq/contracts";
import { loginRequest } from "@routiq/contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveAuthContext } from "./context.js";
import { endSessionByToken, loginWithPin } from "./local.js";
import type { AuthContext, IdentityProvider } from "./types.js";
import type { Db } from "../db/client.js";

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

function unauthorized(reply: FastifyReply, code: AuthErrorCode) {
  return reply.status(401).send({ error: { code } });
}

export function makeRequireAuth(db: Db, identity: IdentityProvider) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) return unauthorized(reply, "AUTH_REQUIRED");

    const verified = await identity.verifyToken(header.slice("Bearer ".length));
    if (!verified) return unauthorized(reply, "AUTH_INVALID_TOKEN");

    const ctx = await resolveAuthContext(db, verified);
    if (!ctx) return unauthorized(reply, "AUTH_INVALID_TOKEN");
    if (ctx.pinChangeRequired && !allowedBeforePinChange(req)) {
      return reply.status(403).send({ error: { code: "PIN_CHANGE_REQUIRED" } });
    }
    req.auth = ctx;
  };
}

/**
 * Until a member replaces a PIN someone else set, their session opens two
 * routes: who they are, and the command that replaces it. Held here, where
 * every read, command and upload passes, so no route can forget the check.
 */
function allowedBeforePinChange(req: FastifyRequest): boolean {
  const route = req.routeOptions.url;
  if (req.method === "GET" && route === "/v1/me") return true;
  if (req.method === "POST" && route === "/v1/commands/:name") {
    return (req.params as { name?: unknown }).name === "change-my-pin";
  }
  return false;
}

export type RequireAuth = ReturnType<typeof makeRequireAuth>;

export function registerAuthRoutes(app: FastifyInstance, db: Db) {
  app.post("/v1/auth/login", async (req, reply) => {
    const parsed = loginRequest.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });

    const result = await loginWithPin(db, parsed.data);
    if (!result.ok) {
      return reply.status(401).send({
        error: {
          code: result.code,
          ...(result.retryAfterSeconds === undefined
            ? {}
            : { metadata: { retryAfterSeconds: result.retryAfterSeconds } }),
        },
      });
    }
    return {
      token: result.session.token,
      expiresAt: result.session.expiresAt.toISOString(),
      pinChangeRequired: result.pinChangeRequired,
    };
  });

  /**
   * Ends the session the bearer token names. Not behind requireAuth: a token
   * that is already dead is already signed out, and the answer is 204 either
   * way. The device forgets its copy whatever this answers.
   */
  app.post("/v1/auth/logout", async (req, reply) => {
    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
      await endSessionByToken(db, header.slice("Bearer ".length));
    }
    return reply.status(204).send();
  });
}
