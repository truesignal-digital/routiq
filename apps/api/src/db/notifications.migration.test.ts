import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { corePack } from "../provisioning/packs/core.js";

const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));

interface Journal {
  entries: Array<{ idx: number; tag: string }>;
}

/**
 * The notifications migration on a company that existed before it (#756): every
 * role may mark its own notices read, as in a new company, and nobody is told
 * about what was already waiting. Its own database in the suite's container (guard T1).
 */
describe("the notifications migration", () => {
  const databaseName = `prenotif_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  const workspaceId = randomUUID();

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-prenotif-"));
    await cp(MIGRATIONS, truncatedFolder, { recursive: true });
    const journalPath = join(truncatedFolder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal;
    const own = journal.entries.find((entry) => entry.tag.endsWith("_notifications"))!;
    journal.entries = journal.entries.filter((entry) => entry.idx < own.idx);
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: truncatedFolder });
    await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [
      workspaceId,
      `prenotif-${workspaceId.slice(0, 8)}`,
    ]);
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  it("lets every role mark its notices read, as a new company's catalog does", async () => {
    const { rows } = await pool.query<{ required_role: string }>(
      `SELECT required_role FROM approval_rules
       WHERE workspace_id = $1 AND command_type = 'mark-notifications-read'
         AND category_code IS NULL AND branch_id IS NULL AND amount_min_minor IS NULL AND amount_max_minor IS NULL`,
      [workspaceId],
    );
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === "mark-notifications-read")
      .map((rule) => rule.requiredRole)
      .sort();
    expect(rows.map((row) => row.required_role).sort()).toEqual(catalog);
    expect(catalog).toHaveLength(6);
  });

  it("starts with an empty bell", async () => {
    expect((await pool.query("SELECT 1 FROM notifications")).rowCount).toBe(0);
  });
});
