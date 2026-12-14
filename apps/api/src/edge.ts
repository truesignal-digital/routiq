import type { AuthErrorCode, CommandErrorCode, TelemetryErrorCode, ValidationErrorCode } from "@routiq/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The HTTP edge answers in the same shape as the rest of the API: a stable
 * code from `@routiq/contracts` (`{ error: { code } }`), never Fastify's
 * English messages, and it refuses input Postgres cannot store before any
 * handler sees it. Found by the API fuzzer (src/fuzz/api-fuzz.test.ts) and its
 * review: an unparseable body, a `__proto__` key, a malformed URL or an unknown
 * route answered in prose; a U+0000, a lone UTF-16 surrogate, a date in year
 * 0000 or a deeply nested body reached Postgres (or the stack) and crashed with
 * a 500.
 */
type EdgeCode = AuthErrorCode | ValidationErrorCode | TelemetryErrorCode | CommandErrorCode | "READ_FAILED";

const send = (reply: FastifyReply, status: number, code: EdgeCode) => reply.status(status).send({ error: { code } });

/** Fastify's own errors, the ones raised before routing (a malformed URL) included. */
export function frameworkError(error: FastifyError, req: FastifyRequest, reply: FastifyReply) {
  const status = error.statusCode ?? 500;
  if (status >= 500) {
    req.log.error({ err: error }, "unhandled request error");
    return send(reply, 500, req.method === "POST" ? "COMMAND_FAILED" : "READ_FAILED");
  }
  if (status === 415) return send(reply, 415, "UNSUPPORTED_MEDIA_TYPE");
  if (status === 429) return send(reply, 429, "RATE_LIMITED");
  if (status === 401) return send(reply, 401, "AUTH_REQUIRED");
  if (status === 404) return send(reply, 404, "REFERENCE_NOT_FOUND");
  // An unparseable or poisoned body, a malformed URL, a body too large: the request itself is invalid.
  return send(reply, status, "VALIDATION_FAILED");
}

export function installEdge(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => send(reply, 404, "REFERENCE_NOT_FOUND"));
  app.setErrorHandler(frameworkError);
  app.addHook("preValidation", async (req, reply) => {
    if (!storable(req.body) || !storable(req.query) || !storable(req.params)) {
      return send(reply, 400, "VALIDATION_FAILED");
    }
  });
}

/** Deeper than any payload the contracts describe; deeper input is refused, not walked. */
export const MAX_DEPTH = 32;

/** A date or timestamp in year 0000: valid ISO 8601 and accepted by Zod, but not a calendar year Postgres knows. */
const YEAR_ZERO = /^0000-\d{2}(?:-\d{2})?(?:[T ].*)?$/;

/** U+0000, or a UTF-16 surrogate without its pair: neither fits in Postgres `text` or `jsonb`. */
const UNSTORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** A string Postgres can store in `text` and `jsonb`, and not a year-0000 date. */
export function storableString(text: string): boolean {
  return !UNSTORABLE.test(text) && !YEAR_ZERO.test(text);
}

/**
 * True when every key and string of `value` can be stored, and it nests no
 * deeper than MAX_DEPTH. Iterative, so hostile depth cannot overflow the stack.
 */
export function storable(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [item, depth] = stack.pop() as [unknown, number];
    if (typeof item === "string") {
      if (!storableString(item)) return false;
      continue;
    }
    if (item === null || typeof item !== "object") continue;
    if (depth >= MAX_DEPTH) return false;
    if (Array.isArray(item)) {
      for (const child of item) stack.push([child, depth + 1]);
      continue;
    }
    for (const [key, child] of Object.entries(item)) {
      if (!storableString(key)) return false;
      stack.push([child, depth + 1]);
    }
  }
  return true;
}
