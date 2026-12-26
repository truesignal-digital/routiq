import { randomBytes, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { inject } from "vitest";
import { createOperatorAccount } from "../auth/operators.js";
import { totpCode, totpStep } from "../auth/totp.js";
import { buildConsoleServer } from "../console/server.js";
import type { Db } from "../db/client.js";
import * as schema from "../db/schema.js";

const ORIGIN = "https://console.test";

/** The suite's database as the Console's own role, with the password global-setup gives it. */
export function consoleDatabaseUrl(ownerUrl: string = inject("databaseUrl")): string {
  const url = new URL(ownerUrl);
  url.username = "routiq_console";
  url.password = "routiq_console";
  return url.toString();
}

export function connectAsConsole(ownerUrl?: string) {
  const pool = new pg.Pool({ connectionString: consoleDatabaseUrl(ownerUrl) });
  // The forced drop of an isolated database can reach a client that is still closing.
  pool.on("error", () => {});
  return { pool, db: drizzle(pool, { schema }) };
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** What an authenticator app does with the typed secret. */
export function phoneSecret(text: string): Buffer {
  const bits = [...text].map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

/** The Console's server on its own role, with one of us signed in to it through the real steps. */
export async function signedInConsole(owner: { db: Db; databaseUrl: string }, displayName = "Linus") {
  const own = connectAsConsole(owner.databaseUrl);
  const app = buildConsoleServer({
    db: own.db,
    origin: ORIGIN,
    secretKey: randomBytes(32),
    logger: false,
    passwordAnswerMs: 0,
  });
  await app.ready();

  let cookie = "";
  const post = async (url: string, payload: object) => {
    const response = await app.inject({ method: "POST", url, payload, headers: { origin: ORIGIN, cookie } });
    return { status: response.statusCode, body: response.json(), headers: response.headers };
  };

  const { link } = await createOperatorAccount(owner.db, { username: `op-${randomUUID().slice(0, 8)}`, displayName });
  const chosen = await post("/v1/setup/password", { link, password: "sept camions bleus" });
  const signedIn = await post("/v1/setup/code", {
    link,
    code: totpCode(phoneSecret(chosen.body.secret), totpStep(new Date())),
  });
  if (signedIn.status !== 200) throw new Error(`Console sign-in: ${JSON.stringify(signedIn.body)}`);
  cookie = String(signedIn.headers["set-cookie"]).split(";")[0]!;

  return {
    app,
    db: own.db,
    post,
    async get(url: string) {
      const response = await app.inject({ method: "GET", url, headers: { cookie } });
      return { status: response.statusCode, body: response.json(), text: response.body };
    },
    async close() {
      await app.close();
      await own.pool.end();
    },
  };
}
