import { loginResponse, type LoginRequest } from "@routiq/contracts";
import { extractApiError } from "../lib/api-error.js";
import { deviceKey } from "./device-key.js";
import type { StoredSession } from "./session.js";

export type LoginResult =
  | { ok: true; session: StoredSession }
  | { ok: false; code: string; retryAfterSeconds?: number };

export async function login(
  request: LoginRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<LoginResult> {
  let response: Response;
  try {
    response = await fetchImpl("/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...request, deviceKey: deviceKey() }),
    });
  } catch {
    return { ok: false, code: "NETWORK_ERROR" };
  }

  const body: unknown = await response.json().catch(() => undefined);

  if (response.ok) {
    const parsed = loginResponse.safeParse(body);
    if (parsed.success) {
      return {
        ok: true,
        session: {
          username: request.username,
          workspaceSlug: request.workspaceSlug,
          token: parsed.data.token,
          expiresAt: parsed.data.expiresAt,
          ...(parsed.data.pinChangeRequired === true ? { pinChangeRequired: true as const } : {}),
        },
      };
    }
  }

  const { code, metadata } = extractApiError(body, "AUTH_FAILED");
  // AUTH_LOCKED and AUTH_TOO_MANY_ATTEMPTS say how long to wait.
  const retryAfterSeconds = metadata?.["retryAfterSeconds"];
  return typeof retryAfterSeconds === "number" ? { ok: false, code, retryAfterSeconds } : { ok: false, code };
}

/**
 * Ends the session on the server, so the token stops working everywhere it
 * was copied, not only on this device. Best effort: offline, or on any error,
 * the device still forgets its copy and the token runs out on its own.
 */
export async function logout(token: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    await fetchImpl("/v1/auth/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } });
  } catch {
    // Signed out here regardless.
  }
}
