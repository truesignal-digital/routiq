import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { inject } from "vitest";
import * as schema from "../db/schema.js";

/** The suite's database as the Console's own role, with the password global-setup gives it. */
export function consoleDatabaseUrl(ownerUrl: string = inject("databaseUrl")): string {
  const url = new URL(ownerUrl);
  url.username = "routiq_console";
  url.password = "routiq_console";
  return url.toString();
}

export function connectAsConsole() {
  const pool = new pg.Pool({ connectionString: consoleDatabaseUrl() });
  return { pool, db: drizzle(pool, { schema }) };
}
