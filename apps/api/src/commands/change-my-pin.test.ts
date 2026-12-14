import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, commands, sessions } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";
import { REDACTED_PIN } from "./redaction.js";

/**
 * change-my-pin: a member replaces their own PIN. What matters is that the old
 * PIN stops working, that only the member's own login can be changed, that a
 * session without the PIN cannot guess it here without limit, and that the
 * PINs are written nowhere.
 */
describe("change-my-pin.v1", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceSlug: string;
  let workspaceId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    workspaceSlug = `ws-mypin-${randomUUID().slice(0, 8)}`;
    const seeded = await seedWorkspace(ctx.db, workspaceSlug);
    workspaceId = seeded.workspace.id;
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function login(username: string, pin: string) {
    return ctx.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { workspaceSlug, username, pin },
    });
  }

  /** A member with a login and a session opened through sign-in, as the app opens one. */
  async function member(role: "DRIVER" | "DIRECTOR" = "DRIVER", pin = "4821") {
    const username = `me-${randomUUID().slice(0, 8)}`;
    const seeded = await seedMember(ctx.db, { workspaceId, role, allBranches: true, username, pin });
    const response = await login(username, pin);
    expect(response.statusCode).toBe(200);
    return { principalId: seeded.principal.id, username, pin, token: response.json().token as string };
  }

  async function change(token: string, payload: Record<string, unknown>, idempotencyKey = `idem-${randomUUID()}`) {
    return ctx.app.inject({
      method: "POST",
      url: "/v1/commands/change-my-pin",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        version: 1,
        envelope: { commandId: randomUUID(), idempotencyKey, origin: "HUMAN_UI" },
        payload,
      },
    });
  }

  async function me(token: string) {
    return ctx.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${token}` } });
  }

  it("replaces the PIN: the new one signs in and the old one no longer does", async () => {
    const m = await member();
    const response = await change(m.token, { currentPin: m.pin, newPin: "905173" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ recordId: m.principalId });

    expect((await login(m.username, "905173")).statusCode).toBe(200);
    const old = await login(m.username, m.pin);
    expect(old.statusCode).toBe(401);
    expect(old.json()).toMatchObject({ error: { code: "AUTH_INVALID_CREDENTIALS" } });
  });

  it("keeps the session it was made on and ends the member's other sessions", async () => {
    const m = await member();
    const other = (await login(m.username, m.pin)).json().token as string;
    expect((await me(other)).statusCode).toBe(200);

    expect((await change(m.token, { currentPin: m.pin, newPin: "905173" })).statusCode).toBe(200);

    expect((await me(m.token)).statusCode).toBe(200);
    expect((await me(other)).statusCode).toBe(401);
  });

  it("changes nobody else's PIN, whatever the caller's role", async () => {
    const director = await member("DIRECTOR");
    const driver = await member();
    const response = await change(director.token, {
      principalId: driver.principalId,
      currentPin: director.pin,
      newPin: "905173",
    });
    expect(response.statusCode).toBe(400);
    expect((await login(driver.username, driver.pin)).statusCode).toBe(200);
    expect((await login(director.username, director.pin)).statusCode).toBe(200);
  });

  it("refuses a wrong current PIN and leaves the PIN as it was", async () => {
    const m = await member();
    const response = await change(m.token, { currentPin: "0000", newPin: "905173" });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: "CURRENT_PIN_INCORRECT" } });
    expect((await login(m.username, m.pin)).statusCode).toBe(200);
    expect((await login(m.username, "905173")).statusCode).toBe(401);
  });

  it("stops PIN changes after five wrong current PINs, even with the right one", async () => {
    const m = await member();
    for (let attempt = 0; attempt < 5; attempt++) {
      const wrong = await change(m.token, { currentPin: `000${attempt}`, newPin: "905173" });
      expect(wrong.json()).toMatchObject({ error: { code: "CURRENT_PIN_INCORRECT" } });
    }

    const locked = await change(m.token, { currentPin: m.pin, newPin: "905173" });
    expect(locked.statusCode).toBe(429);
    const body = locked.json();
    expect(body).toMatchObject({ error: { code: "PIN_CHANGE_LOCKED" } });
    const retryAfter = body.error.metadata.retryAfterSeconds as number;
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(15 * 60);
    // One counter for the PIN wherever it is typed: sign-in is locked too, so
    // a guesser cannot move to the sign-in screen for five more tries.
    expect((await login(m.username, m.pin)).json()).toMatchObject({ error: { code: "AUTH_LOCKED" } });
  });

  it("counts wrong PINs typed at sign-in and here together", async () => {
    const m = await member();
    for (let attempt = 0; attempt < 3; attempt++) await login(m.username, "0000");
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await change(m.token, { currentPin: "0000", newPin: "905173" })).statusCode).toBe(422);
    }
    expect((await change(m.token, { currentPin: m.pin, newPin: "905173" })).statusCode).toBe(429);
  });

  it("holds the limit when guesses arrive all at once, and never lets the right PIN through behind them", async () => {
    const m = await member();
    // Wrong guesses fired together, with the right PIN in the middle of them.
    const guesses = Array.from({ length: 40 }, (_, i) => (i === 20 ? m.pin : String(1000 + i)));
    const responses = await Promise.all(guesses.map((pin) => change(m.token, { currentPin: pin, newPin: "905173" })));
    const codes = responses.map((response) => (response.statusCode === 200 ? "OK" : response.json().error.code));

    // The right PIN either got in before the fifth wrong one or was refused as
    // locked. Getting in resets the count, as a right PIN at sign-in does, so
    // at most five wrong PINs come before it and five after.
    const right = codes[20];
    expect(["OK", "PIN_CHANGE_LOCKED"]).toContain(right);
    const wrongAllowed = right === "OK" ? 10 : 5;
    expect(codes.filter((code) => code === "CURRENT_PIN_INCORRECT").length).toBeLessThanOrEqual(wrongAllowed);
    expect(codes.filter((code) => code === "PIN_CHANGE_LOCKED").length).toBeGreaterThanOrEqual(39 - wrongAllowed);
    if (right === "OK") {
      expect((await login(m.username, "905173")).statusCode).toBe(200);
    } else {
      expect((await login(m.username, "905173")).statusCode).not.toBe(200);
    }
  });

  it("refuses while the login itself is locked from wrong sign-ins", async () => {
    const m = await member();
    for (let attempt = 0; attempt < 5; attempt++) await login(m.username, "0000");
    const response = await change(m.token, { currentPin: m.pin, newPin: "905173" });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ error: { code: "PIN_CHANGE_LOCKED" } });
  });

  it("refuses a new PIN equal to the current one", async () => {
    const m = await member();
    const response = await change(m.token, { currentPin: m.pin, newPin: m.pin });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
  });

  it("writes neither PIN into the receipt, refused or committed, and audits the change", async () => {
    const m = await member("DRIVER", "731904");
    expect((await change(m.token, { currentPin: "558211", newPin: "662190" })).statusCode).toBe(422);
    const done = await change(m.token, { currentPin: "731904", newPin: "662190" });
    expect(done.statusCode).toBe(200);

    const receipts = await ctx.db
      .select({ payload: commands.payload, status: commands.status })
      .from(commands)
      .where(and(eq(commands.workspaceId, workspaceId), eq(commands.initiatedByPrincipalId, m.principalId)));
    expect(receipts.map((r) => r.status).sort()).toEqual(["EXECUTED", "REJECTED"]);
    const stored = JSON.stringify(receipts);
    for (const pin of ["731904", "558211", "662190"]) expect(stored).not.toContain(pin);
    expect(receipts[0]!.payload).toEqual({ currentPin: REDACTED_PIN, newPin: REDACTED_PIN });

    const [event] = await ctx.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.eventType, "member.pin-changed"), eq(auditEvents.entityId, m.principalId)));
    expect(event).toBeDefined();
    expect(JSON.stringify(event)).not.toContain("662190");
  });

  it("replays an honest retry under the same key instead of changing twice", async () => {
    const m = await member();
    const key = `idem-${randomUUID()}`;
    expect((await change(m.token, { currentPin: m.pin, newPin: "905173" }, key)).statusCode).toBe(200);
    const replay = await change(m.token, { currentPin: m.pin, newPin: "905173" }, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ idempotentReplay: true });
    expect((await login(m.username, "905173")).statusCode).toBe(200);
  });
});

/**
 * A PIN someone else set (add-member, reset-member-pin, provisioning) must be
 * replaced before the member does anything else (owner decision 2026-12-14).
 */
describe("choosing your own PIN at first sign-in", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceSlug: string;
  let directorToken: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    workspaceSlug = `ws-firstpin-${randomUUID().slice(0, 8)}`;
    const seeded = await seedWorkspace(ctx.db, workspaceSlug);
    const username = `dir-${randomUUID().slice(0, 8)}`;
    await seedMember(ctx.db, { workspaceId: seeded.workspace.id, role: "DIRECTOR", allBranches: true, username, pin: "4821" });
    directorToken = (
      await ctx.app.inject({ method: "POST", url: "/v1/auth/login", payload: { workspaceSlug, username, pin: "4821" } })
    ).json().token as string;
  });

  afterAll(async () => {
    await ctx.close();
  });

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  async function command(token: string, name: string, payload: Record<string, unknown>) {
    return ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: auth(token),
      payload: {
        version: name === "add-member" ? 2 : 1,
        envelope: { commandId: randomUUID(), idempotencyKey: `idem-${randomUUID()}`, origin: "HUMAN_UI" },
        payload,
      },
    });
  }

  async function login(username: string, pin: string) {
    return ctx.app.inject({ method: "POST", url: "/v1/auth/login", payload: { workspaceSlug, username, pin } });
  }

  async function addedMember(pin = "4821") {
    const principalId = randomUUID();
    const username = `new-${randomUUID().slice(0, 8)}`;
    const added = await command(directorToken, "add-member", {
      principalId,
      displayName: "Nouveau",
      username,
      pin,
      // An Administrator reads branches, so the read below shows only the PIN gate.
      role: "ADMIN",
      branchScope: "ALL",
    });
    expect(added.statusCode).toBe(200);
    return { principalId, username, pin };
  }

  it("asks a member an Administrator added for a PIN of their own, and holds everything else", async () => {
    const m = await addedMember();
    const signedIn = await login(m.username, m.pin);
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.json()).toMatchObject({ pinChangeRequired: true });
    const token = signedIn.json().token as string;

    const me = await ctx.app.inject({ method: "GET", url: "/v1/me", headers: auth(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ pinChangeRequired: true });
    expect(me.json()).not.toHaveProperty("sessionId");

    const read = await ctx.app.inject({ method: "GET", url: "/v1/branches", headers: auth(token) });
    expect(read.statusCode).toBe(403);
    expect(read.json()).toEqual({ error: { code: "PIN_CHANGE_REQUIRED" } });
    const write = await command(token, "add-note", { noteId: randomUUID(), assetId: randomUUID(), body: "x" });
    expect(write.statusCode).toBe(403);
    expect(write.json()).toEqual({ error: { code: "PIN_CHANGE_REQUIRED" } });

    expect((await command(token, "change-my-pin", { currentPin: m.pin, newPin: "905173" })).statusCode).toBe(200);

    expect((await ctx.app.inject({ method: "GET", url: "/v1/branches", headers: auth(token) })).statusCode).toBe(200);
    const meAfter = await ctx.app.inject({ method: "GET", url: "/v1/me", headers: auth(token) });
    expect(meAfter.json()).not.toHaveProperty("pinChangeRequired");
    expect((await login(m.username, "905173")).json()).toMatchObject({ pinChangeRequired: false });
  });

  it("asks again after an Administrator resets the PIN", async () => {
    const m = await addedMember();
    const first = (await login(m.username, m.pin)).json().token as string;
    expect((await command(first, "change-my-pin", { currentPin: m.pin, newPin: "905173" })).statusCode).toBe(200);

    expect((await command(directorToken, "reset-member-pin", { principalId: m.principalId, pin: "318264" })).statusCode).toBe(200);
    expect((await login(m.username, "318264")).json()).toMatchObject({ pinChangeRequired: true });
  });

  it("does not hold members whose PIN is their own", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/v1/branches", headers: auth(directorToken) })).statusCode).toBe(200);
  });
});

describe("POST /v1/auth/logout", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceSlug: string;
  let workspaceId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    workspaceSlug = `ws-logout-${randomUUID().slice(0, 8)}`;
    workspaceId = (await seedWorkspace(ctx.db, workspaceSlug)).workspace.id;
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("ends the session on the server, so the token opens nothing afterwards", async () => {
    const username = `out-${randomUUID().slice(0, 8)}`;
    await seedMember(ctx.db, { workspaceId, role: "DRIVER", allBranches: true, username, pin: "4821" });
    const token = (
      await ctx.app.inject({ method: "POST", url: "/v1/auth/login", payload: { workspaceSlug, username, pin: "4821" } })
    ).json().token as string;
    const other = (
      await ctx.app.inject({ method: "POST", url: "/v1/auth/login", payload: { workspaceSlug, username, pin: "4821" } })
    ).json().token as string;
    const auth = (t: string) => ({ authorization: `Bearer ${t}` });

    const out = await ctx.app.inject({ method: "POST", url: "/v1/auth/logout", headers: auth(token) });
    expect(out.statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "GET", url: "/v1/me", headers: auth(token) })).statusCode).toBe(401);
    // Only that session: the member's other device stays signed in.
    expect((await ctx.app.inject({ method: "GET", url: "/v1/me", headers: auth(other) })).statusCode).toBe(200);
  });

  it("answers 204 for a dead, unknown or missing token alike", async () => {
    for (const headers of [{ authorization: "Bearer not-a-token" }, {}]) {
      const out = await ctx.app.inject({ method: "POST", url: "/v1/auth/logout", headers });
      expect(out.statusCode).toBe(204);
    }
    const left = await ctx.db.select().from(sessions).where(eq(sessions.workspaceId, workspaceId));
    expect(left.length).toBeGreaterThan(0);
  });
});
