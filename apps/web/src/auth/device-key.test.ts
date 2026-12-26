// @vitest-environment jsdom
import { loginRequest } from "@routiq/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { login } from "./api.js";
import { deviceKey } from "./device-key.js";

const request = { workspaceSlug: "sotrafret", username: "amina", pin: "482193" };

function serverAnswering(status: number) {
  const sent: unknown[] = [];
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ error: { code: "AUTH_INVALID_CREDENTIALS" } }), { status });
  });
  return { sent, fetchImpl: fetchImpl as unknown as typeof fetch };
}

describe("the key a phone signs in with", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("stays the same on one phone and differs on another", () => {
    const first = deviceKey();
    expect(deviceKey()).toBe(first);
    localStorage.clear();
    expect(deviceKey()).not.toBe(first);
  });

  it("goes with every sign-in, in the shape the server accepts", async () => {
    const { sent, fetchImpl } = serverAnswering(401);
    await login(request, fetchImpl);
    await login(request, fetchImpl);
    expect(sent).toEqual(Array(2).fill({ ...request, deviceKey: deviceKey() }));
    expect(loginRequest.safeParse(sent[0]).success).toBe(true);
  });

  it("replaces a damaged key instead of sending one the server refuses", () => {
    localStorage.setItem("routiq.device.v1", "damaged");
    expect(loginRequest.shape.deviceKey.safeParse(deviceKey()).success).toBe(true);
    expect(deviceKey()).not.toBe("damaged");
  });

  it("signs in without a key when the browser cannot keep one", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const { sent, fetchImpl } = serverAnswering(401);
    await login(request, fetchImpl);
    expect(sent).toEqual([request]);
  });
});
