import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { credentials, sessions, signInDevices, signInFailures } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";

/**
 * The limits on guessing a PIN (#962). Two things have to hold together: a
 * guesser gets fewer tries as they go on, and nobody can use those limits to
 * keep a company's own people out of the phones they already use.
 */
describe("limits on guessing a PIN", () => {
  const PIN = "482193";
  const WRONG = "000000";
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let slug: string;
  let workspaceId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });
  // A company of its own for each test: the company's count is shared by everyone in it.
  beforeEach(async () => {
    slug = `ws-limits-${randomUUID().slice(0, 8)}`;
    workspaceId = (await seedWorkspace(ctx.db, slug)).workspace.id;
  });

  const newDevice = () => randomBytes(32).toString("base64url");

  async function person(role: "DRIVER" | "DIRECTOR" = "DRIVER") {
    const username = `p-${randomUUID().slice(0, 8)}`;
    const { principal } = await seedMember(ctx.db, { workspaceId, role, allBranches: true, username, pin: PIN });
    return { username, principalId: principal.id };
  }

  async function signIn(username: string, pin: string, deviceKey?: string, workspaceSlug = slug) {
    const response = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { workspaceSlug, username, pin, ...(deviceKey === undefined ? {} : { deviceKey }) },
    });
    const body = response.json() as {
      token?: string;
      error?: { code: string; metadata?: { retryAfterSeconds: number } };
    };
    return {
      code: body.error?.code ?? "OK",
      wait: body.error?.metadata?.retryAfterSeconds,
      token: body.token ?? "",
    };
  }

  async function wrong(times: number, username: string, deviceKey?: string) {
    const codes: string[] = [];
    for (let i = 0; i < times; i++) codes.push((await signIn(username, WRONG, deviceKey)).code);
    return codes;
  }

  function command(name: string, token: string, payload: Record<string, unknown>) {
    return ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        version: 1,
        envelope: { commandId: randomUUID(), idempotencyKey: `idem-${randomUUID()}`, origin: "HUMAN_UI" },
        payload,
      },
    });
  }

  it.each([
    ["on a new device", false],
    ["on a phone that has signed in before", true],
  ])("locks longer after every five wrong PINs %s, and waiting does not start the count again", async (_where, known) => {
    const { username } = await person();
    const phone = known ? newDevice() : undefined;
    if (phone) expect((await signIn(username, PIN, phone)).code).toBe("OK");

    let time = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      for (const lock of [15 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR, 24 * HOUR]) {
        expect(await wrong(5, username, phone)).toEqual(Array(5).fill("AUTH_INVALID_CREDENTIALS"));
        expect(await signIn(username, PIN, phone)).toMatchObject({ code: "AUTH_LOCKED", wait: lock / 1000 });
        time += lock;
      }
      expect((await signIn(username, PIN, phone)).code).toBe("OK");

      // The right PIN is what starts it again from the shortest lock.
      await wrong(5, username, phone);
      expect(await signIn(username, PIN, phone)).toMatchObject({ code: "AUTH_LOCKED", wait: 15 * 60 });
    } finally {
      clock.mockRestore();
    }
  });

  it("does not lock a person out of the phone they already use when a stranger locks their username", async () => {
    const { username } = await person();
    const phone = newDevice();
    await signIn(username, PIN, phone);

    await wrong(5, username, newDevice());
    expect((await signIn(username, PIN)).code).toBe("AUTH_LOCKED");
    expect((await signIn(username, PIN, phone)).code).toBe("OK");

    // Signing in on the known phone does not give the stranger five more tries.
    expect((await signIn(username, PIN, newDevice())).code).toBe("AUTH_LOCKED");
  });

  it("knows a phone for the people who signed in on it, not for others", async () => {
    const [amina, ibrahim] = [await person(), await person()];
    const phone = newDevice();
    await signIn(amina.username, PIN, phone);

    await wrong(5, ibrahim.username, phone);
    expect((await signIn(ibrahim.username, PIN, newDevice())).code).toBe("AUTH_LOCKED");
    expect((await signIn(amina.username, PIN, phone)).code).toBe("OK");
  });

  it("keeps one row for a phone however often the person signs in, and never the key itself", async () => {
    const { username, principalId } = await person();
    const phone = newDevice();
    const results = await Promise.all(Array.from({ length: 4 }, () => signIn(username, PIN, phone)));
    expect(results.map((result) => result.code)).toEqual(Array(4).fill("OK"));

    const devices = await ctx.db.select().from(signInDevices).where(eq(signInDevices.principalId, principalId));
    expect(devices).toHaveLength(1);
    expect(JSON.stringify(devices)).not.toContain(phone);
    const opened = await ctx.db.select().from(sessions).where(eq(sessions.principalId, principalId));
    expect(opened.map((session) => session.signInDeviceId)).toEqual(Array(4).fill(devices[0]!.id));
  });

  it("refuses a device key that is not 32 random bytes", async () => {
    const { username } = await person();
    expect((await signIn(username, PIN, "short")).code).toBe("VALIDATION_FAILED");
  });

  describe("across a company", () => {
    /** One PIN tried on many usernames, real and invented, so no single login locks. */
    async function spray(tries: number) {
      const real = await Promise.all(Array.from({ length: 5 }, () => person()));
      const codes: string[] = [];
      for (let i = 0; i < tries; i++) {
        const username = i % 3 === 0 ? real[i % 5]!.username : `invented-${i}`;
        codes.push((await signIn(username, WRONG, newDevice())).code);
      }
      return codes;
    }

    it("makes new devices wait after 30 wrong tries in an hour, whoever they name and whatever the PIN", async () => {
      const { username } = await person();
      let time = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => time);
      try {
        expect(await spray(30)).toEqual(Array(30).fill("AUTH_INVALID_CREDENTIALS"));

        const refused = { code: "AUTH_TOO_MANY_ATTEMPTS", wait: 3600 };
        expect(await signIn(username, PIN)).toMatchObject(refused);
        expect(await signIn(username, WRONG)).toMatchObject(refused);
        expect(await signIn("nobody", WRONG)).toMatchObject(refused);

        // A refused try neither counts against the person nor makes the wait longer.
        const [login] = await ctx.db
          .select()
          .from(credentials)
          .where(and(eq(credentials.workspaceId, workspaceId), eq(credentials.username, username)));
        expect(login).toMatchObject({ failedAttempts: 0, lockedUntil: null });
        time += HOUR - 1000;
        expect(await signIn(username, PIN)).toMatchObject({ code: "AUTH_TOO_MANY_ATTEMPTS", wait: 1 });
        time += 1000;
        expect((await signIn(username, PIN)).code).toBe("OK");
      } finally {
        clock.mockRestore();
      }
    });

    it("lets known phones and other companies sign in meanwhile", async () => {
      const { username } = await person();
      const phone = newDevice();
      await signIn(username, PIN, phone);
      const otherSlug = `ws-limits-${randomUUID().slice(0, 8)}`;
      const other = await seedWorkspace(ctx.db, otherSlug);
      await seedMember(ctx.db, {
        workspaceId: other.workspace.id, role: "DRIVER", allBranches: true, username, pin: PIN,
      });

      await spray(30);
      expect((await signIn(username, PIN, newDevice())).code).toBe("AUTH_TOO_MANY_ATTEMPTS");
      expect((await signIn(username, PIN, phone)).code).toBe("OK");
      expect((await signIn(username, PIN, newDevice(), otherSlug)).code).toBe("OK");
    });

    it("does not count wrong PINs typed on known phones", async () => {
      const { username } = await person();
      const phone = newDevice();
      await signIn(username, PIN, phone);
      await wrong(4, username, phone);
      const [row] = await ctx.db.select().from(signInFailures).where(eq(signInFailures.workspaceId, workspaceId));
      expect(row?.failures).toBe(0);
    });

    it("answers 30 of 60 tries sent at the same moment, and no more", async () => {
      const codes = (
        await Promise.all(Array.from({ length: 60 }, (_, i) => signIn(`invented-${i}`, WRONG, newDevice())))
      ).map((result) => result.code);
      expect(codes.filter((code) => code === "AUTH_INVALID_CREDENTIALS")).toHaveLength(30);
      expect(codes.filter((code) => code === "AUTH_TOO_MANY_ATTEMPTS")).toHaveLength(30);
    });

    it("answers an unknown company like a wrong PIN, however often it is tried", async () => {
      for (let i = 0; i < 32; i++) {
        expect((await signIn("someone", WRONG, newDevice(), "no-such-company")).code).toBe("AUTH_INVALID_CREDENTIALS");
      }
    });
  });

  describe("change my PIN", () => {
    it("still works on the person's phone while a stranger has their username locked", async () => {
      const { username } = await person();
      const phone = newDevice();
      const { token } = await signIn(username, PIN, phone);
      await wrong(5, username, newDevice());

      expect((await command("change-my-pin", token, { currentPin: PIN, newPin: "905173" })).statusCode).toBe(200);
      expect((await signIn(username, "905173", phone)).code).toBe("OK");
    });

    it("counts wrong current PINs on the phone, with sign-in on it", async () => {
      const { username } = await person();
      const phone = newDevice();
      const { token } = await signIn(username, PIN, phone);
      const change = (currentPin: string) => command("change-my-pin", token, { currentPin, newPin: "905173" });

      await wrong(2, username, phone);
      for (let i = 0; i < 3; i++) {
        expect((await change(WRONG)).json()).toMatchObject({ error: { code: "CURRENT_PIN_INCORRECT" } });
      }
      expect((await change(PIN)).json()).toMatchObject({ error: { code: "PIN_CHANGE_LOCKED" } });
      expect((await signIn(username, PIN, phone)).code).toBe("AUTH_LOCKED");
      expect((await signIn(username, PIN, newDevice())).code).toBe("OK");
    });
  });

  it("shows a phone's lock in the members list, and a PIN reset lifts every lock", async () => {
    const { username, principalId } = await person();
    const director = await person("DIRECTOR");
    const { token } = await signIn(director.username, PIN);
    const phone = newDevice();
    await signIn(username, PIN, phone);

    const status = async (filter = "") => {
      const list = await ctx.app.inject({
        method: "GET", url: `/v1/members?limit=100${filter}`, headers: { authorization: `Bearer ${token}` },
      });
      const { items } = list.json() as { items: Array<{ principalId: string; status: string }> };
      return items.find((item) => item.principalId === principalId)?.status;
    };
    expect(await status()).toBe("ACTIVE");
    await wrong(5, username, phone);
    expect(await status()).toBe("LOCKED");
    expect(await status("&status=LOCKED")).toBe("LOCKED");
    expect(await status("&status=ACTIVE")).toBeUndefined();
    await wrong(5, username, newDevice());

    expect((await command("reset-member-pin", token, { principalId, pin: "731952" })).statusCode).toBe(200);
    expect(await status()).toBe("PIN_PENDING");
    expect((await signIn(username, "731952", phone)).code).toBe("OK");
    expect((await signIn(username, "731952", newDevice())).code).toBe("OK");
  });
});
