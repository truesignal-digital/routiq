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
const TAG_SUFFIX = "_opening_stock";
const COMMAND = "record-opening-stock";

/**
 * Migration 0059 (opening stock, owner decision 2026-12-15) on workspaces that
 * predate it: each gets the catalog's rules for record-opening-stock, the same
 * as a new workspace's; the ledger gains `stock_movements_opening_ck`; a second
 * run adds nothing. Located by tag, so a renumber does not break it. Its own
 * database inside the suite's container (guard T1).
 */
describe("opening stock migration", () => {
  const databaseName = `stocko_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  const existing = randomUUID();

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-opening-stock-"));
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

    await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [existing, `stocko-${existing.slice(0, 8)}`]);
    await pool.query(`INSERT INTO branches (workspace_id, code, name) VALUES ($1, 'DLA', 'Douala')`, [existing]);

    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  async function rules(): Promise<string[]> {
    const rows = (
      await pool.query<{ required_role: string }>(
        `SELECT required_role FROM approval_rules
         WHERE workspace_id = $1 AND command_type = $2
           AND category_code IS NULL AND branch_id IS NULL
           AND amount_min_minor IS NULL AND amount_max_minor IS NULL`,
        [existing, COMMAND],
      )
    ).rows;
    return rows.map((row) => row.required_role).sort();
  }

  it("gives an existing workspace the catalog's rules for record-opening-stock", async () => {
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === COMMAND)
      .map((rule) => rule.requiredRole)
      .sort();
    expect(catalog).toEqual(["ADMIN", "DIRECTOR"]);
    expect(await rules()).toEqual(catalog);
  });

  it("adds the opening check to the ledger", async () => {
    const rows = (
      await pool.query(`SELECT conname FROM pg_constraint WHERE conname = 'stock_movements_opening_ck'`)
    ).rows;
    expect(rows).toHaveLength(1);
  });

  it("adds nothing when the file runs again", async () => {
    const journal = JSON.parse(await readFile(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    const tag = journal.entries.find((entry) => entry.tag.endsWith(TAG_SUFFIX))!.tag;
    const fileSql = await readFile(join(MIGRATIONS, `${tag}.sql`), "utf8");
    const before = await rules();
    for (const statement of fileSql.split("--> statement-breakpoint")) {
      await pool.query(statement);
    }
    expect(await rules()).toEqual(before);
  });
});
