import { describe, expect, it, vi } from "vitest";
import { login, logout } from "./api.js";

const request = { workspaceSlug: "transports-ngwa", username: "patrice", pin: "444444" };
const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("sign-in and sign-out calls", () => {
  it("carries the server's choose-your-PIN request into the stored session", async () => {
    const result = await login(
      request,
      answer(200, { token: "t1", expiresAt: "2026-12-28T10:00:00+01:00", pinChangeRequired: true }),
    );
    expect(result).toEqual({
      ok: true,
      session: { ...{ workspaceSlug: request.workspaceSlug, username: request.username }, token: "t1", expiresAt: "2026-12-28T10:00:00+01:00", pinChangeRequired: true },
    });
  });

  it("stores no request when the PIN is the member's own, or an older server says nothing", async () => {
    for (const extra of [{ pinChangeRequired: false }, {}]) {
      const result = await login(request, answer(200, { token: "t1", expiresAt: "2026-12-28T10:00:00+01:00", ...extra }));
      expect(result.ok && result.session.pinChangeRequired).toBeUndefined();
    }
  });

  it("ends the session on the server with the token it held", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    await logout("t1", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith("/v1/auth/logout", { method: "POST", headers: { authorization: "Bearer t1" } });
  });

  it("signs out on the device even when the server cannot be reached", async () => {
    await expect(logout("t1", vi.fn(async () => Promise.reject(new TypeError("offline"))))).resolves.toBeUndefined();
  });
});
