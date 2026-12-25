import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import Fastify from "fastify";
import pg from "pg";
import { describe, expect, inject, it } from "vitest";
import { consoleDatabaseUrl } from "../test/console.js";
import { guardConsoleRoutes } from "./access.js";
import { startConsole } from "./boot.js";
import { assertConsoleRole } from "./server.js";

const settings = () => ({
  CONSOLE_URL: "https://console.test",
  CONSOLE_DATABASE_URL: consoleDatabaseUrl(),
  CONSOLE_SECRET_KEY: "0a".repeat(32),
  PORT: "0",
});

describe("the Console's server starts", () => {
  it("as routiq_console, and answers", async () => {
    const app = await startConsole(settings());
    try {
      expect((await app.inject({ method: "GET", url: "/health" })).json()).toEqual({ status: "ok" });
      expect((await app.inject({ method: "GET", url: "/v1/session" })).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});

describe("the Console's server refuses to start", () => {
  it.each(["DATABASE_URL", "AUTH_DATABASE_URL", "MIGRATION_DATABASE_URL", "POSTGRES_PASSWORD"])(
    "when it can see %s",
    async (name) => {
      const start = startConsole({ ...settings(), [name]: "a-secret-value" });
      await expect(start).rejects.toThrow(name);
      await expect(start).rejects.not.toThrow("a-secret-value");
    },
  );

  it.each([
    ["the owner", () => inject("databaseUrl")],
    [
      "the company app's role",
      () => {
        const url = new URL(inject("databaseUrl"));
        url.username = url.password = "routiq_app";
        return url.toString();
      },
    ],
  ])("as %s", async (_who, url) => {
    await expect(startConsole({ ...settings(), CONSOLE_DATABASE_URL: url() })).rejects.toThrow("routiq_console");
  });

  // Roles belong to the whole server, so each change stays inside a transaction that is undone.
  it.each([
    ["nothing", undefined],
    ["SUPERUSER", "alter role routiq_console superuser"],
    ["BYPASSRLS", "alter role routiq_console bypassrls"],
    ["CREATEROLE", "alter role routiq_console createrole"],
    ["CREATEDB", "alter role routiq_console createdb"],
    ["REPLICATION", "alter role routiq_console replication"],
    ["another role's rights", "grant routiq_app to routiq_console"],
  ])("as routiq_console with %s added, unless that is nothing", async (_right, change) => {
    const owner = new pg.Pool({ connectionString: inject("databaseUrl"), max: 1 });
    const undo = new Error("undo");
    try {
      await drizzle(owner)
        .transaction(async (tx) => {
          if (change !== undefined) await tx.execute(sql.raw(change));
          await tx.execute(sql`set local role routiq_console`);
          const check = expect(assertConsoleRole(tx));
          await (change === undefined ? check.resolves.toBeUndefined() : check.rejects.toThrow("no extra rights"));
          throw undo;
        })
        .catch((error: unknown) => {
          if (error !== undo) throw error;
        });
    } finally {
      await owner.end();
    }
  });

  it.each([
    ["CONSOLE_URL", undefined],
    ["CONSOLE_URL", "http://console.test"],
    ["CONSOLE_URL", "https://console.test/admin"],
    ["CONSOLE_URL", "console.test"],
    ["CONSOLE_DATABASE_URL", ""],
    ["CONSOLE_SECRET_KEY", undefined],
    ["CONSOLE_SECRET_KEY", "change-me-64-hex-characters"],
  ])("with %s set to %s", async (name, value) => {
    await expect(startConsole({ ...settings(), [name]: value })).rejects.toThrow(name);
  });

  it("with a route that does not say who may call it", () => {
    const app = Fastify();
    guardConsoleRoutes(app, { origin: "https://console.test", signIn: { readSession: async () => null } });
    expect(() => app.get("/v1/companies", async () => [])).toThrow("GET /v1/companies does not declare consoleAccess");
  });

  it("as a real process, reading no .env and printing no secret", async () => {
    const apiRoot = fileURLToPath(new URL("../..", import.meta.url));
    const tsx = fileURLToPath(new URL("../../node_modules/.bin/tsx", import.meta.url));
    const start = (extra: Record<string, string>) =>
      new Promise<{ code: number | null; output: string }>((resolve) => {
        const child = spawn(tsx, ["src/console/boot.ts"], {
          cwd: apiRoot,
          env: { PATH: process.env["PATH"], HOME: process.env["HOME"], ...settings(), ...extra },
        });
        let output = "";
        const read = (chunk: Buffer) => {
          output += chunk.toString();
          if (output.includes("Server listening")) child.kill();
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        child.on("close", (code) => resolve({ code, output }));
      });

    const refused = await start({ AUTH_DATABASE_URL: inject("databaseUrl") });
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("AUTH_DATABASE_URL must not be in its environment");
    expect(refused.output).not.toContain(inject("databaseUrl"));
    expect((await start({})).output).toContain("Server listening");
  }, 60_000);
});
