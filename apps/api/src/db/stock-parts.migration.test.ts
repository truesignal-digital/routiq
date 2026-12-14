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
const TAG_SUFFIX = "_stock_parts";
const COMMANDS = ["create-inventory-item", "update-inventory-item"] as const;

/**
 * Migration 0054 (Stock parts, #753) on workspaces that predate it: each gets
 * the catalog's rules for the two part commands; a workspace that already had
 * Stock on gets one "Magasin principal" per branch, one without Stock gets
 * none; and a second run adds nothing. Located by tag, so a renumber does not
 * break it. Its own database inside the suite's container (guard T1).
 */
describe("stock parts migration", () => {
  const databaseName = `stock_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  const withStock = randomUUID();
  const withoutStock = randomUUID();

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-stock-"));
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

    for (const id of [withStock, withoutStock]) {
      await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [id, `stock-${id.slice(0, 8)}`]);
      await pool.query(
        `INSERT INTO branches (workspace_id, code, name) VALUES ($1, 'DLA', 'Douala'), ($1, 'YDE', 'Yaoundé')`,
        [id],
      );
    }
    // The vendor turned Stock on for one of them before the tables existed.
    const principal = randomUUID();
    const command = randomUUID();
    await pool.query(`INSERT INTO principals (id, principal_type, display_name) VALUES ($1, 'HUMAN', 'Admin')`, [principal]);
    await pool.query(
      `INSERT INTO memberships (workspace_id, principal_id, role, all_branches) VALUES ($1, $2, 'ADMIN', true)`,
      [withStock, principal],
    );
    await pool.query(
      `INSERT INTO commands (id, workspace_id, command_type, origin, status, initiated_by_principal_id, idempotency_key, payload)
       VALUES ($1, $2, 'enable-module', 'API', 'EXECUTED', $3, 'seed-1', '{}')`,
      [command, withStock, principal],
    );
    await pool.query(
      `INSERT INTO workspace_modules (workspace_id, module_code, enabled, updated_by_command_id) VALUES ($1, 'INVENTORY', true, $2)`,
      [withStock, command],
    );

    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  async function rolesFor(workspaceId: string, commandType: string): Promise<string[]> {
    const rows = (
      await pool.query<{ required_role: string }>(
        `SELECT required_role FROM approval_rules
         WHERE workspace_id = $1 AND command_type = $2
           AND category_code IS NULL AND branch_id IS NULL
           AND amount_min_minor IS NULL AND amount_max_minor IS NULL`,
        [workspaceId, commandType],
      )
    ).rows;
    return rows.map((row) => row.required_role).sort();
  }

  async function magasins(workspaceId: string) {
    return (
      await pool.query<{ code: string; name: string; is_default: boolean }>(
        `SELECT b.code, s.name, s.is_default FROM stock_locations s
         JOIN branches b ON b.id = s.branch_id
         WHERE s.workspace_id = $1 ORDER BY b.code`,
        [workspaceId],
      )
    ).rows;
  }

  it.each(COMMANDS)("gives every existing workspace the catalog's rules for %s", async (commandType) => {
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === commandType)
      .map((rule) => rule.requiredRole)
      .sort();
    expect(catalog.length).toBeGreaterThan(0);
    expect(await rolesFor(withStock, commandType)).toEqual(catalog);
    expect(await rolesFor(withoutStock, commandType)).toEqual(catalog);
  });

  it("gives each branch of a workspace with Stock on its Magasin principal, and the others none", async () => {
    expect(await magasins(withStock)).toEqual([
      { code: "DLA", name: "Magasin principal", is_default: true },
      { code: "YDE", name: "Magasin principal", is_default: true },
    ]);
    expect(await magasins(withoutStock)).toEqual([]);
  });

  it("adds nothing when the file runs again", async () => {
    const journal = JSON.parse(await readFile(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    const tag = journal.entries.find((entry) => entry.tag.endsWith(TAG_SUFFIX))!.tag;
    const fileSql = await readFile(join(MIGRATIONS, `${tag}.sql`), "utf8");
    const count = async () =>
      (
        await pool.query<{ rules: number; magasins: number }>(
          `SELECT
             (SELECT count(*)::int FROM approval_rules WHERE command_type = ANY($1)) AS rules,
             (SELECT count(*)::int FROM stock_locations) AS magasins`,
          [[...COMMANDS]],
        )
      ).rows[0];
    const before = await count();
    for (const statement of fileSql.split("--> statement-breakpoint")) {
      await pool.query(statement);
    }
    expect(await count()).toEqual(before);
  });
});
