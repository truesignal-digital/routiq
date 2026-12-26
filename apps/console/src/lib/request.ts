import { consoleErrorBody, type ConsoleErrorCode } from "@routiq/contracts/console";
import type { z } from "zod";

const TIMEOUT_MS = 20_000;

/** `UNREACHABLE` stands for no network, no answer in time, and any answer the contract does not describe. */
export class ConsoleError extends Error {
  constructor(
    readonly code: ConsoleErrorCode | "UNREACHABLE",
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
  }
}

export async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ConsoleError("UNREACHABLE");
  }
  if (response.ok) return response;
  const parsed = consoleErrorBody.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new ConsoleError("UNREACHABLE");
  throw new ConsoleError(parsed.data.error.code, parsed.data.error.retryAfterSeconds);
}

export async function read<T>(schema: z.ZodType<T>, response: Response): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new ConsoleError("UNREACHABLE");
  return parsed.data;
}
