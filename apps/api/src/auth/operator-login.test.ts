import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { SESSION_COOKIE } from "../console/access.js";
import { buildConsoleServer, PASSWORD_ANSWER_MS } from "../console/server.js";
import { operators, principals } from "../db/schema.js";
import { connectAsConsole } from "../test/console.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";
import { createOperatorAccount, disableOperatorAccount, resetOperatorAccount } from "./operators.js";
import { hashPin } from "./pin.js";
import { totpCode, totpStep } from "./totp.js";

const ORIGIN = "https://console.test";
const PASSWORD = "sept camions bleus";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const HOUR = 60 * MINUTE;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** What an authenticator app does with the typed secret. */
function phoneSecret(text: string): Buffer {
  const bits = [...text].map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

describe("our staff's sign-in", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let own: ReturnType<typeof connectAsConsole>;
  let app: FastifyInstance;
  const secretKey = randomBytes(32);

  let clock = new Date("2027-01-04T08:00:00Z").getTime();
  const pass = (ms: number) => {
    clock += ms;
  };
  const now = () => new Date(clock);

  beforeAll(async () => {
    ctx = await createTestApp();
    own = connectAsConsole();
    app = buildConsoleServer({ db: own.db, origin: ORIGIN, secretKey, now, logger: false, passwordAnswerMs: 0 });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await own.pool.end();
    await ctx.close();
  });

  // Every test starts on a fresh 30-second step, so codes never repeat by accident.
  afterEach(() => pass(5 * MINUTE));

  function post(path: string, payload: object, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> {
    return app.inject({ method: "POST", url: path, payload, headers: { origin: ORIGIN, ...headers } });
  }

  function cookieOf(response: LightMyRequestResponse): string {
    const header = String(response.headers["set-cookie"] ?? "");
    return header.slice(0, header.indexOf(";"));
  }

  async function sessionStatus(cookie: string): Promise<number> {
    return (await app.inject({ method: "GET", url: "/v1/session", headers: { cookie } })).statusCode;
  }

  interface Person {
    username: string;
    link: string;
    secret: Buffer;
    cookie: string;
  }

  const code = (person: Pick<Person, "secret">, drift = 0) => totpCode(person.secret, totpStep(now()) + drift);
  const wrongCode = (person: Pick<Person, "secret">) => {
    const near = [-1, 0, 1].map((drift) => code(person, drift));
    return ["000000", "111111", "222222", "333333"].find((guess) => !near.includes(guess))!;
  };

  async function finishSetup(username: string, link: string): Promise<Person> {
    const chosen = await post("/v1/setup/password", { link, password: PASSWORD });
    expect(chosen.statusCode, chosen.body).toBe(200);
    const secret = phoneSecret(chosen.json<{ secret: string }>().secret);
    const done = await post("/v1/setup/code", { link, code: code({ secret }) });
    expect(done.statusCode, done.body).toBe(200);
    pass(MINUTE);
    return { username, link, secret, cookie: cookieOf(done) };
  }

  async function person(displayName = "Linus"): Promise<Person> {
    const username = `op-${randomUUID().slice(0, 8)}`;
    const { link } = await createOperatorAccount(ctx.db, { username, displayName }, now());
    return finishSetup(username, link);
  }

  const password = (username: string, typed = PASSWORD) =>
    post("/v1/sign-in/password", { username, password: typed });

  async function step(someone: Person): Promise<string> {
    const response = await password(someone.username);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{ step: string }>().step;
  }

  async function signIn(someone: Person): Promise<string> {
    const response = await post("/v1/sign-in/code", { step: await step(someone), code: code(someone) });
    expect(response.statusCode, response.body).toBe(200);
    pass(MINUTE);
    return cookieOf(response);
  }

  const error = (response: LightMyRequestResponse) =>
    response.json<{ error: { code: string; retryAfterSeconds?: number } }>().error;

  async function events(username: string): Promise<string[]> {
    const rows = await ctx.db.execute(sql`
      select e.kind from platform.operator_events e join platform.operators o on o.id = e.operator_id
      where o.username = ${username} order by e.occurred_at, e.kind
    `);
    return rows.rows.map((row) => String(row["kind"]));
  }

  describe("the setup link", () => {
    it("lets the person choose a password and a phone once, within the hour", async () => {
      const username = `op-${randomUUID().slice(0, 8)}`;
      const { link } = await createOperatorAccount(ctx.db, { username, displayName: "Linus" }, now());
      const opened = await post("/v1/setup/open", { link });
      expect(opened.json()).toEqual({
        username,
        displayName: "Linus",
        expiresAt: new Date(clock + HOUR).toISOString(),
      });

      expect((await password(username)).statusCode, "no password yet").toBe(401);
      expect(error(await post("/v1/setup/code", { link, code: "123456" })).code, "no phone yet").toBe("CODE_REFUSED");
      expect((await post("/v1/setup/password", { link, password: "onze lettre" })).statusCode).toBe(400);

      const someone = await finishSetup(username, link);
      expect(await sessionStatus(someone.cookie)).toBe(200);
      for (const path of ["/v1/setup/open", "/v1/setup/password", "/v1/setup/code"]) {
        const again = await post(path, { link, password: PASSWORD, code: code(someone) });
        expect([path, again.statusCode, error(again).code]).toEqual([path, 410, "SETUP_LINK_INVALID"]);
      }
      expect(await events(username)).toEqual(["ACCOUNT_CREATED", "SETUP_COMPLETED", "SIGNED_IN"]);
    });

    it("opens the account once when it arrives twice together", async () => {
      const username = `op-${randomUUID().slice(0, 8)}`;
      const { link } = await createOperatorAccount(ctx.db, { username, displayName: "Linus" }, now());
      const chosen = await post("/v1/setup/password", { link, password: PASSWORD });
      const secret = phoneSecret(chosen.json<{ secret: string }>().secret);
      // Held here until both have read the link and wait, so they truly overlap.
      // The count needs its own connection: a transaction sees one fixed list of activity.
      const answers = await ctx.db.transaction(async (tx) => {
        await tx.execute(sql`select 1 from platform.operators where username = ${username} for update`);
        const sent = [0, 1].map((drift) => post("/v1/setup/code", { link, code: code({ secret }, drift) }));
        await expect
          .poll(async () => {
            const waiting = await ctx.db.execute(sql`
              select count(*)::int as n from pg_stat_activity
              where usename = 'routiq_console' and wait_event_type = 'Lock'
            `);
            return waiting.rows[0]!["n"];
          })
          .toBe(2);
        return sent;
      }).then((sent) => Promise.all(sent));
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 410]);
      expect(await events(username)).toEqual(["ACCOUNT_CREATED", "SETUP_COMPLETED", "SIGNED_IN"]);
    });

    it("stops working after an hour", async () => {
      const { link } = await createOperatorAccount(
        ctx.db,
        { username: `op-${randomUUID().slice(0, 8)}`, displayName: "Linus" },
        now(),
      );
      pass(HOUR - 1);
      expect((await post("/v1/setup/open", { link })).statusCode).toBe(200);
      pass(1);
      expect((await post("/v1/setup/open", { link })).statusCode).toBe(410);
      expect((await post("/v1/setup/password", { link, password: PASSWORD })).statusCode).toBe(410);
    });

    it("does not open an account whose password is chosen but whose phone is not", async () => {
      const username = `op-${randomUUID().slice(0, 8)}`;
      const { link } = await createOperatorAccount(ctx.db, { username, displayName: "Linus" }, now());
      await post("/v1/setup/password", { link, password: PASSWORD });
      expect(error(await password(username)).code).toBe("SIGN_IN_REFUSED");
    });

    it("keeps nothing readable in the database", async () => {
      const someone = await person();
      const [row] = await ctx.db.select().from(operators).where(eq(operators.username, someone.username));
      const kept = JSON.stringify(row);
      expect(kept).not.toContain(PASSWORD);
      expect(kept).not.toContain(someone.secret.toString("hex"));
      expect(kept).not.toContain(someone.link);
      const token = someone.cookie.split("=")[1]!;
      const sessions = await ctx.db.execute(sql`select token_hash from platform.operator_sessions`);
      expect(sessions.rows.map((session) => session["token_hash"])).not.toContain(token);
    });
  });

  describe("password, then code", () => {
    it("opens a session after both and nothing after the password alone", async () => {
      const someone = await person();
      const first = await password(someone.username.toUpperCase());
      expect(first.statusCode).toBe(200);
      expect(first.headers["set-cookie"]).toBeUndefined();
      const earned = first.json<{ step: string }>().step;
      expect(await sessionStatus(`${SESSION_COOKIE}=${earned}`)).toBe(401);

      const second = await post("/v1/sign-in/code", { step: earned, code: code(someone) });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({
        operator: { username: someone.username, displayName: "Linus" },
        expiresAt: new Date(clock + 8 * HOUR).toISOString(),
      });
      const cookie = String(second.headers["set-cookie"]);
      for (const rule of [/^__Host-/, /; Path=\/(;|$)/, /; HttpOnly/, /; Secure/, /; SameSite=Strict/]) {
        expect(cookie).toMatch(rule);
      }
      expect(cookie).not.toMatch(/domain/i);
      expect(second.headers["cache-control"]).toBe("no-store");
      expect(await sessionStatus(cookieOf(second))).toBe(200);
    });

    it("refuses a code that was already used, even with a new step", async () => {
      const someone = await person();
      const spent = code(someone);
      const [one, two] = [await step(someone), await step(someone)];
      expect((await post("/v1/sign-in/code", { step: one, code: spent })).statusCode).toBe(200);
      const again = await post("/v1/sign-in/code", { step: two, code: spent });
      expect([again.statusCode, error(again).code]).toEqual([401, "CODE_REFUSED"]);
      expect(error(await post("/v1/sign-in/code", { step: one, code: code(someone, 1) })).code).toBe("STEP_EXPIRED");
    });

    it("gives one code to one of two requests that arrive together", async () => {
      const someone = await person();
      const steps = [await step(someone), await step(someone)];
      const answers = await Promise.all(
        steps.map((earned) => post("/v1/sign-in/code", { step: earned, code: code(someone) })),
      );
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 401]);
    });

    it("opens one session when one step arrives twice, each time with a good code", async () => {
      const someone = await person();
      const earned = await step(someone);
      const answers = await Promise.all(
        [0, 1].map((drift) => post("/v1/sign-in/code", { step: earned, code: code(someone, drift) })),
      );
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 401]);
      expect((await events(someone.username)).filter((kind) => kind === "SIGNED_IN")).toHaveLength(2);
    });

    it("gives five minutes to type the code", async () => {
      const someone = await person();
      const earned = await step(someone);
      pass(5 * MINUTE);
      const late = await post("/v1/sign-in/code", { step: earned, code: code(someone) });
      expect([late.statusCode, error(late).code]).toEqual([401, "STEP_EXPIRED"]);
    });

    it("refuses a company's App Access", async () => {
      const { workspace } = await seedWorkspace(ctx.db);
      const username = `dir-${randomUUID().slice(0, 8)}`;
      const { principal } = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", username });
      const pinHash = await hashPin(PASSWORD);
      await ctx.db.execute(sql`
        insert into credentials (workspace_id, principal_id, username, pin_hash)
        values (${workspace.id}, ${principal.id}, ${username}, ${pinHash})
        on conflict do nothing
      `);
      expect(error(await password(username)).code).toBe("SIGN_IN_REFUSED");
    });

    it("signs a staff account in to no company", async () => {
      const someone = await person();
      const { workspace } = await seedWorkspace(ctx.db);
      const login = await ctx.app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { workspaceSlug: workspace.slug, username: someone.username, pin: "2468" },
      });
      expect(login.statusCode).toBe(401);
      const me = await ctx.app.inject({
        method: "GET",
        url: "/v1/me",
        headers: { authorization: `Bearer ${someone.cookie.split("=")[1]}` },
      });
      expect(me.statusCode).toBe(401);
    });
  });

  describe("wrong tries", () => {
    it("locks the account for 15 minutes after five in a row, passwords and codes together", async () => {
      const someone = await person();
      for (let i = 0; i < 3; i++) await password(someone.username, "wrong password");
      const earned = await step(someone);
      const fourth = await post("/v1/sign-in/code", { step: earned, code: wrongCode(someone) });
      expect([fourth.statusCode, error(fourth).code]).toEqual([401, "CODE_REFUSED"]);
      const fifth = await post("/v1/sign-in/code", { step: earned, code: wrongCode(someone) });
      expect(fifth.statusCode).toBe(423);
      expect(error(fifth)).toEqual({ code: "ACCOUNT_LOCKED", retryAfterSeconds: 900 });
      // The right code does not open a locked account.
      expect(error(await post("/v1/sign-in/code", { step: earned, code: code(someone) })).code).toBe("ACCOUNT_LOCKED");

      pass(15 * MINUTE - 1);
      expect((await password(someone.username)).statusCode).toBe(401);
      pass(1);
      expect((await password(someone.username)).statusCode).toBe(200);
      expect(await events(someone.username)).toContain("ACCOUNT_LOCKED");
    });

    it("starts the count again after a full sign-in, not after a right password", async () => {
      const someone = await person();
      for (let i = 0; i < 4; i++) await password(someone.username, "wrong password");
      await signIn(someone);
      for (let i = 0; i < 4; i++) await password(someone.username, "wrong password");
      expect((await password(someone.username)).statusCode).toBe(200);
      await password(someone.username, "wrong password");
      expect((await password(someone.username)).statusCode).toBe(401);
    });

    it("counts every one of several wrong passwords sent together", async () => {
      const someone = await person();
      await Promise.all(Array.from({ length: 5 }, () => password(someone.username, "wrong password")));
      expect((await password(someone.username)).statusCode).toBe(401);
    });

    it("answers a wrong password, an unknown username, a locked and a closed account the same way", async () => {
      const [wrong, locked, closed] = [await person(), await person(), await person()];
      for (let i = 0; i < 5; i++) await password(locked.username, "wrong password");
      await ctx.db.update(operators).set({ closedAt: now() }).where(eq(operators.username, closed.username));
      const answers = [
        await password(wrong.username, "wrong password"),
        await password(`nobody-${randomUUID().slice(0, 6)}`),
        await password(locked.username),
        await password(closed.username),
      ].map((answer) => [answer.statusCode, answer.body]);
      expect(answers).toEqual(Array(4).fill([401, '{"error":{"code":"SIGN_IN_REFUSED"}}']));
    });

    it("takes at least the same time to answer them, so the time tells nothing either", async () => {
      const someone = await person();
      const timed = buildConsoleServer({ db: own.db, origin: ORIGIN, secretKey, now, logger: false });
      try {
        await timed.ready();
        const answer = async (username: string) => {
          const started = performance.now();
          const response = await timed.inject({
            method: "POST",
            url: "/v1/sign-in/password",
            payload: { username, password: "wrong password" },
            headers: { origin: ORIGIN },
          });
          expect(error(response).code).toBe("SIGN_IN_REFUSED");
          return performance.now() - started;
        };
        const took = await Promise.all([answer(`nobody-${randomUUID().slice(0, 6)}`), answer(someone.username)]);
        // A timer may fire a moment early by this clock.
        for (const ms of took) expect(ms).toBeGreaterThan(PASSWORD_ANSWER_MS - 5);
      } finally {
        await timed.close();
      }
    });

    it("closes the account at fifteen wrong codes within 30 days, good sign-ins in between or not", async () => {
      const someone = await person();
      const spend = async (tries: number) => {
        const earned = await step(someone);
        let last: LightMyRequestResponse | undefined;
        for (let i = 0; i < tries; i++) {
          last = await post("/v1/sign-in/code", { step: earned, code: wrongCode(someone) });
        }
        return last!;
      };
      for (let round = 0; round < 3; round++) {
        await spend(4);
        await signIn(someone);
        pass(DAY);
      }
      expect(error(await spend(2)).code).toBe("CODE_REFUSED");
      const fifteenth = await spend(1);
      expect([fifteenth.statusCode, error(fifteenth).code]).toEqual([423, "ACCOUNT_CLOSED"]);
      pass(40 * DAY);
      expect((await password(someone.username)).statusCode, "time does not reopen it").toBe(401);
      expect(await events(someone.username)).toContain("ACCOUNT_CLOSED");

      const { link } = await resetOperatorAccount(ctx.db, someone.username, now());
      const back = await finishSetup(someone.username, link);
      expect(await sessionStatus(await signIn(back))).toBe(200);
    });

    it("forgets a wrong code after 30 days, and never closes for wrong passwords", async () => {
      const someone = await person();
      for (let round = 0; round < 4; round++) {
        const earned = await step(someone);
        for (let i = 0; i < 4; i++) await post("/v1/sign-in/code", { step: earned, code: wrongCode(someone) });
        await signIn(someone);
        pass(11 * DAY);
      }
      for (let round = 0; round < 4; round++) {
        for (let i = 0; i < 5; i++) await password(someone.username, "wrong password");
        pass(15 * MINUTE);
      }
      expect(await sessionStatus(await signIn(someone))).toBe(200);
    });
  });

  describe("a session", () => {
    it("ends after eight hours, whatever happens in it", async () => {
      const someone = await person();
      const cookie = await signIn(someone);
      pass(8 * HOUR - MINUTE - 1);
      expect(await sessionStatus(cookie)).toBe(200);
      pass(1);
      expect(await sessionStatus(cookie)).toBe(401);
    });

    it("ends at sign-out, and leaves the person's other session alone", async () => {
      const someone = await person();
      const [first, second] = [await signIn(someone), await signIn(someone)];
      expect(first).not.toBe(second);
      const out = await post("/v1/sign-out", {}, { cookie: first });
      expect(out.statusCode).toBe(204);
      expect(String(out.headers["set-cookie"])).toMatch(/^__Host-routiq-console=;.*Max-Age=0/);
      expect(await sessionStatus(first)).toBe(401);
      expect(await sessionStatus(second)).toBe(200);
      expect((await events(someone.username)).filter((kind) => kind === "SIGNED_OUT")).toHaveLength(1);
    });

    it("ends when the account is reset, with the password, the phone and the open step", async () => {
      const someone = await person();
      const cookie = await signIn(someone);
      const earned = await step(someone);
      const { link } = await resetOperatorAccount(ctx.db, someone.username, now());
      expect(await sessionStatus(cookie)).toBe(401);
      expect(error(await post("/v1/sign-in/code", { step: earned, code: code(someone) })).code).toBe("STEP_EXPIRED");
      expect((await password(someone.username)).statusCode).toBe(401);
      const back = await finishSetup(someone.username, link);
      expect(await sessionStatus(back.cookie)).toBe(200);
      expect(await sessionStatus(cookie), "the old session stays ended").toBe(401);
    });

    it("ends when the account is disabled, for good", async () => {
      const someone = await person();
      const cookie = await signIn(someone);
      await disableOperatorAccount(ctx.db, someone.username, now());
      expect(await sessionStatus(cookie)).toBe(401);
      expect((await password(someone.username)).statusCode).toBe(401);
      await expect(resetOperatorAccount(ctx.db, someone.username, now())).rejects.toThrow("No open account");

      const [old] = await ctx.db.select().from(operators).where(eq(operators.username, someone.username));
      const [principal] = await ctx.db.select().from(principals).where(eq(principals.id, old!.principalId));
      expect(principal?.disabledAt).not.toBeNull();
      // Someone who comes back is a new account, so old changes keep their author.
      const { link } = await createOperatorAccount(ctx.db, { username: someone.username, displayName: "Linus" }, now());
      expect(await sessionStatus((await finishSetup(someone.username, link)).cookie)).toBe(200);
    });
  });

  describe("where a request comes from", () => {
    it.each([undefined, "null", "https://evil.test", "https://app.console.test", "http://console.test"])(
      "refuses a write from %s",
      async (origin) => {
        const someone = await person();
        const response = await app.inject({
          method: "POST",
          url: "/v1/sign-out",
          payload: {},
          headers: { cookie: someone.cookie, ...(origin === undefined ? {} : { origin }) },
        });
        expect([response.statusCode, error(response).code]).toEqual([403, "ORIGIN_REFUSED"]);
        expect(await sessionStatus(someone.cookie)).toBe(200);
      },
    );

    it("allows no other site to read an answer", async () => {
      const response = await app.inject({ method: "GET", url: "/health", headers: { origin: "https://evil.test" } });
      expect(Object.keys(response.headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
    });
  });

  it("answers an unknown address and a broken body without detail", async () => {
    const unknown = await app.inject({ method: "GET", url: "/v1/companies" });
    expect([unknown.statusCode, unknown.body]).toEqual([404, '{"error":{"code":"NOT_FOUND"}}']);
    const broken = await app.inject({
      method: "POST",
      url: "/v1/sign-in/password",
      payload: '{"username": "linus", "password": "hunter2"',
      headers: { origin: ORIGIN, "content-type": "application/json" },
    });
    expect([broken.statusCode, broken.body]).toEqual([400, '{"error":{"code":"VALIDATION_FAILED"}}']);
  });
});

/** The scripts as we run them on the server: child processes over the owner's connection. */
describe("the command line", () => {
  const run = promisify(execFile);
  const apiRoot = fileURLToPath(new URL("../..", import.meta.url));
  const tsx = fileURLToPath(new URL("../../node_modules/.bin/tsx", import.meta.url));
  let ctx: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  function script(name: string, ...args: string[]) {
    const ownerUrl = inject("databaseUrl");
    return run(tsx, [`scripts/${name}.ts`, ...args], {
      cwd: apiRoot,
      env: { ...process.env, DATABASE_URL: ownerUrl, AUTH_DATABASE_URL: ownerUrl, CONSOLE_URL: ORIGIN },
      timeout: 60_000,
    });
  }

  it("makes, resets and disables an account, and signs module changes as itself", async () => {
    const { workspace } = await seedWorkspace(ctx.db);
    const username = `op-${randomUUID().slice(0, 8)}`;
    const created = await script("operator", "create", "--username", username, "--name", "Linus");
    expect(created.stdout).toMatch(/^https:\/\/console\.test\/setup#[\w-]{43}\n/);
    await expect(script("operator", "create", "--username", username, "--name", "Linus")).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("already exists"),
    });

    // The lowest id is the one the command line used to pick.
    await ctx.db.execute(sql`
      with staff as (
        insert into principals (id, principal_type, display_name)
        values ('00000000-0000-4000-8000-000000000000', 'VENDOR_OPERATOR', 'A colleague') returning id
      )
      insert into platform.operators (principal_id, username, display_name)
      select id, 'colleague', 'A colleague' from staff
    `);
    await script("entitlement", "--workspace", workspace.slug, "--disable-module", "MAINTENANCE");
    const author = await ctx.db.execute(sql`
      select p.principal_type as type, exists (select from platform.operators o where o.principal_id = p.id) as staff
      from commands c join principals p on p.id = c.initiated_by_principal_id
      where c.workspace_id = ${workspace.id} and c.command_type = 'disable-module'
    `);
    // Not its name: other test files leave vendor principals of their own in the shared database.
    expect(author.rows).toEqual([{ type: "VENDOR_OPERATOR", staff: false }]);

    const reset = await script("operator", "reset", "--username", username);
    expect(reset.stdout).toMatch(/^https:\/\/console\.test\/setup#/);
    expect(reset.stdout.split("\n")[0]).not.toBe(created.stdout.split("\n")[0]);
    await script("operator", "disable", "--username", username);
    await expect(script("operator", "reset", "--username", username)).rejects.toMatchObject({ code: 1 });
    await expect(script("operator", "create", "--username", username)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Usage:"),
    });
  }, 120_000);
});
