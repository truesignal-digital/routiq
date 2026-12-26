import {
  consoleErrorBody,
  consoleSession,
  operatorPasswordResponse,
  operatorSetupPasswordResponse,
  operatorSetupResponse,
  type ConsoleErrorCode,
  type ConsoleSession,
  type OperatorCodeRequest,
  type OperatorPasswordRequest,
  type OperatorPasswordResponse,
  type OperatorSetupCodeRequest,
  type OperatorSetupPasswordRequest,
  type OperatorSetupPasswordResponse,
  type OperatorSetupResponse,
} from "@routiq/contracts/console";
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

async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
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

async function read<T>(schema: z.ZodType<T>, response: Response): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new ConsoleError("UNREACHABLE");
  return parsed.data;
}

/** Null when nobody is signed in. */
export async function readSession(): Promise<ConsoleSession | null> {
  try {
    return await read(consoleSession, await call("GET", "/v1/session"));
  } catch (error) {
    if (error instanceof ConsoleError && error.code === "SESSION_REQUIRED") return null;
    throw error;
  }
}

export async function sendPassword(request: OperatorPasswordRequest): Promise<OperatorPasswordResponse> {
  return read(operatorPasswordResponse, await call("POST", "/v1/sign-in/password", request));
}

export async function sendCode(request: OperatorCodeRequest): Promise<ConsoleSession> {
  return read(consoleSession, await call("POST", "/v1/sign-in/code", request));
}

export async function signOut(): Promise<void> {
  await call("POST", "/v1/sign-out");
}

export async function openSetupLink(link: string): Promise<OperatorSetupResponse> {
  return read(operatorSetupResponse, await call("POST", "/v1/setup/open", { link }));
}

export async function choosePassword(
  request: OperatorSetupPasswordRequest,
): Promise<OperatorSetupPasswordResponse> {
  return read(operatorSetupPasswordResponse, await call("POST", "/v1/setup/password", request));
}

export async function finishSetup(request: OperatorSetupCodeRequest): Promise<ConsoleSession> {
  return read(consoleSession, await call("POST", "/v1/setup/code", request));
}
