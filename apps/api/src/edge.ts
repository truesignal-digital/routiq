import type { FastifyError, FastifyInstance } from "fastify";

/**
 * The HTTP edge answers in the same shape as the rest of the API: a stable
 * code from `@routiq/contracts` (`{ error: { code } }`), never Fastify's
 * English messages. Found by the API fuzzer (src/fuzz/api-fuzz.test.ts): a
 * body Fastify cannot parse, a `__proto__` key, or an unknown route answered
 * with prose and no code, and a U+0000 anywhere in a request reached Postgres,
 * which cannot store it in text or jsonb, and crashed the command with a 500.
 */
export function installEdge(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: "REFERENCE_NOT_FOUND" } }));

  app.setErrorHandler((error: FastifyError, req, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      req.log.error({ err: error }, "unhandled request error");
      return reply.status(500).send({ error: { code: req.method === "POST" ? "COMMAND_FAILED" : "READ_FAILED" } });
    }
    if (status === 415) return reply.status(415).send({ error: { code: "UNSUPPORTED_MEDIA_TYPE" } });
    if (status === 429) return reply.status(429).send({ error: { code: "RATE_LIMITED" } });
    if (status === 401) return reply.status(401).send({ error: { code: "AUTH_REQUIRED" } });
    if (status === 404) return reply.status(404).send({ error: { code: "REFERENCE_NOT_FOUND" } });
    // An unparseable or poisoned body, a body too large, a bad header: the request itself is invalid.
    return reply.status(status).send({ error: { code: "VALIDATION_FAILED" } });
  });

  app.addHook("preValidation", async (req, reply) => {
    if (hasNul(req.body) || hasNul(req.query) || hasNul(req.params)) {
      return reply.status(400).send({ error: { code: "VALIDATION_FAILED" } });
    }
  });
}

const NUL = "\u0000";

/** True when a U+0000 appears in any string or key of `value`, at any depth. */
export function hasNul(value: unknown, depth = 0): boolean {
  if (typeof value === "string") return value.includes(NUL);
  if (value === null || typeof value !== "object" || depth > 64) return false;
  if (Array.isArray(value)) return value.some((item) => hasNul(item, depth + 1));
  return Object.entries(value).some(([key, item]) => key.includes(NUL) || hasNul(item, depth + 1));
}
