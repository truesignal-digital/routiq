import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { hasNul } from "../edge.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";

/** Each failure the API fuzzer found, kept as a plain example so it reads on its own. */
describe("found by fuzzing", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let token: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    const { workspace } = await seedWorkspace(ctx.db);
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    ({ token } = await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id }));
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const command = (name: string, payload: unknown, raw?: string) =>
    ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      payload: raw ?? JSON.stringify({ version: 1, envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" }, payload }),
    });

  const code = (response: { body: string }) => (JSON.parse(response.body) as { error?: { code?: string } }).error?.code;

  it("refuses a U+0000 anywhere in a request instead of crashing on Postgres", async () => {
    const response = await command("lock-period", { periodCode: "2026-01", note: "a\u0000b" });
    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe("VALIDATION_FAILED");
    expect(hasNul({ list: [{ ["k\u0000"]: 1 }] })).toBe(true);
    expect(hasNul({ list: [{ k: "plain" }] })).toBe(false);
  });

  it("answers an unparseable or poisoned body with a stable code", async () => {
    for (const raw of ["{", '{"__proto__":{"polluted":true}}']) {
      const response = await command("lock-period", undefined, raw);
      expect(response.statusCode, raw).toBe(400);
      expect(code(response), raw).toBe("VALIDATION_FAILED");
    }
  });

  it("answers an unknown route with a stable code", async () => {
    const response = await ctx.app.inject({ method: "GET", url: "/v1/no-such-read", headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(404);
    expect(code(response)).toBe("REFERENCE_NOT_FOUND");
  });

  it("locks a period in a year before 1000, and refuses year 0", async () => {
    const early = await command("lock-period", { periodCode: "0023-12" });
    expect(early.statusCode, early.body).toBe(200);
    const zero = await command("lock-period", { periodCode: "0000-05" });
    expect(zero.statusCode, zero.body).toBe(400);
    expect(code(zero)).toBe("VALIDATION_FAILED");
  });

  it("refuses a meter reading on an unknown vehicle as a missing reference", async () => {
    const response = await command("record-meter-reading", {
      readingId: randomUUID(),
      assetId: randomUUID(),
      readingType: "ODOMETER",
      value: 0,
      observedAt: "2026-01-01T00:00:00.000Z",
      source: "ACTIVITY_START",
    });
    expect(response.statusCode, response.body).toBe(422);
    expect(code(response)).toBe("REFERENCE_NOT_FOUND");
  });
});
