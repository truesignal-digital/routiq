import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "../db/schema.js";
import { readConsoleConfig } from "./config.js";
import { buildConsoleServer } from "./server.js";

/**
 * The Console's entrypoint: its own process and environment file (ADR-0020). It
 * never migrates, reads no `.env`, and must not import `db/client.ts`, which
 * opens the company app's two connections.
 */
export async function startConsole(env: NodeJS.ProcessEnv) {
  const config = readConsoleConfig(env);
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  // Unhandled, a dropped idle client would end the process; the pool reconnects.
  pool.on("error", (error: Error & { code?: string }) => {
    console.error("[db] console pool idle client error", { code: error.code, message: error.message });
  });
  const app = buildConsoleServer({
    db: drizzle(pool, { schema }),
    origin: config.origin,
    secretKey: config.secretKey,
  });
  app.addHook("onClose", () => pool.end());
  try {
    await app.listen({ port: config.port, host: "0.0.0.0" });
  } catch (error) {
    await app.close();
    throw error;
  }
  return app;
}

if (process.argv[1]?.endsWith("console/boot.ts")) {
  startConsole(process.env).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The Console could not start.");
    process.exit(1);
  });
}
