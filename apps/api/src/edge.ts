import type { AuthErrorCode, CommandErrorCode, TelemetryErrorCode, ValidationErrorCode } from "@routiq/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The HTTP edge answers in the same shape as the rest of the API: a stable
 * code from `@routiq/contracts` (`{ error: { code } }`), never Fastify's
 * English messages, and it refuses input Postgres cannot store before any
 * handler sees it. Found by the API fuzzer (src/fuzz/api-fuzz.test.ts) and its
 * review: an unparseable body, a `__proto__` key, a malformed URL or an unknown
 * route answered in prose; a U+0000, a lone UTF-16 surrogate or a deeply
 * nested body reached Postgres (or the stack) and crashed with a 500.
 *
 * A time outside the years Postgres stores (year 0000, or an offset that
 * carries the instant past 9999) is not refused here: the edge cannot tell a
 * date from text that looks like one ("0000-01" is a fine asset code). Postgres
 * refuses it, and `inputDataException` turns that refusal into
 * 400 VALIDATION_FAILED in the command and read failure paths.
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

/** U+0000, or a UTF-16 surrogate without its pair: neither fits in Postgres `text` or `jsonb`. */
const UNSTORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** A string Postgres can store in `text` and `jsonb`. */
export function storableString(text: string): boolean {
  return !UNSTORABLE.test(text);
}

/** An ISO date or timestamp whose UTC instant falls in years 1 to 9999, the range `date` and `timestamptz` share here. */
export function storableInstant(text: string): boolean {
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return false;
  const year = new Date(ms).getUTCFullYear();
  return year >= 1 && year <= 9999;
}

/**
 * Postgres data exceptions only a request's own values cause: a date or time
 * out of range (22007, 22008), a time-zone offset it refuses (22009), text it
 * cannot encode (22P05, 22021). They answer 400 VALIDATION_FAILED, not 500.
 * Everything else stays a server failure.
 */
const INPUT_DATA_EXCEPTIONS = new Set(["22007", "22008", "22009", "22P05", "22021"]);

/**
 * Commands also take integers the contracts leave unbounded (a leg's distance,
 * a passenger count): one past what a Postgres `integer` column holds fails as
 * 22003. A read never binds such a value, so there 22003 stays a server failure
 * (a sum overflowing is a bug to see, #799).
 */
const COMMAND_INPUT_EXCEPTIONS = new Set([...INPUT_DATA_EXCEPTIONS, "22003"]);

export function commandInputException(error: unknown): boolean {
  return hasCode(error, COMMAND_INPUT_EXCEPTIONS);
}

export function inputDataException(error: unknown): boolean {
  return hasCode(error, INPUT_DATA_EXCEPTIONS);
}

function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
  let current = error;
  for (let hops = 0; hops < 8 && current !== null && typeof current === "object"; hops++) {
    if ("code" in current && typeof current.code === "string" && codes.has(current.code)) {
      return true;
    }
    current = "cause" in current ? current.cause : null;
  }
  return false;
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
