import { fileURLToPath } from "node:url";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function globalSetup(project: TestProject) {
  const container = await new PostgreSqlContainer("postgres:17-alpine").start();
  const databaseUrl = container.getConnectionUri();

  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
    });
    // The migration leaves this role without one and a deploy sets it. Set once
    // here because roles belong to the whole container, not to a test's database.
    await pool.query("ALTER ROLE routiq_console PASSWORD 'routiq_console'");
  } finally {
    await pool.end();
  }

  project.provide("databaseUrl", databaseUrl);

  return async () => {
    await container.stop();
  };
}
