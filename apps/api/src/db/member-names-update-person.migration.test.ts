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
const TAG_SUFFIX = "_member_names_update_person";

/**
 * 0071 (#887) on a workspace that predates it: both roles that may correct a
 * person get the rule a new workspace's catalog gives them, and the runtime
 * role may set a principal's name and nothing else on that row. Its own
 * database inside the suite's container (guard T1).
 */
describe("update-person migration", () => {
  const databaseName = `mnames_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-mnames-"));
    await cp(MIGRATIONS, truncatedFolder, { recursive: true });
    const journalPath = join(truncatedFolder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const own = journal.entries.find((entry) => entry.tag.endsWith(TAG_SUFFIX));
    expect(own).toBeDefined();
    journal.entries = journal.entries.filter((entry) => entry.idx < own!.idx);
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: truncatedFolder });

    await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [
      workspaceId,
      `mnames-${workspaceId.slice(0, 8)}`,
    ]);

    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  it("gives Direction and Administrators the catalog's rule, unbounded", async () => {
    const rows = (
      await pool.query<{ required_role: string }>(
        `SELECT required_role FROM approval_rules
         WHERE workspace_id = $1 AND command_type = 'update-person'
           AND category_code IS NULL AND branch_id IS NULL
           AND amount_min_minor IS NULL AND amount_max_minor IS NULL`,
        [workspaceId],
      )
    ).rows;
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === "update-person")
      .map((rule) => rule.requiredRole)
      .sort();
    expect(rows.map((row) => row.required_role).sort()).toEqual(catalog);
    expect(catalog).toEqual(["ADMIN", "DIRECTOR"]);
  });

  it("lets the runtime role change a principal's name and no other column", async () => {
    const { rows } = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.role_column_grants
       WHERE grantee = 'routiq_app' AND table_name = 'principals' AND privilege_type = 'UPDATE'`,
    );
    expect(rows).toEqual([{ column_name: "display_name" }]);
  });
});
