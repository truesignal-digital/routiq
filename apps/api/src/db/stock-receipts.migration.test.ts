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
const TAG_SUFFIX = "_stock_receipts";
const COMMANDS = ["receive-stock", "reverse-stock-receipt"] as const;

/**
 * Migration 0055 (Stock receipts, #757) on workspaces that predate it: each
 * gets the catalog's rules for receive-stock and reverse-stock-receipt and the
 * "Achats pour le magasin" expense category, the same as a new workspace's;
 * the ledger is append-only for the runtime role; a second run adds nothing.
 * Located by tag, so a renumber does not break it. Its own database inside the
 * suite's container (guard T1).
 */
describe("stock receipts migration", () => {
  const databaseName = `stockr_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-stock-receipts-"));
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
      await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [id, `stockr-${id.slice(0, 8)}`]);
      await pool.query(`INSERT INTO branches (workspace_id, code, name) VALUES ($1, 'DLA', 'Douala')`, [id]);
    }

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

  it.each(COMMANDS)("gives every existing workspace the catalog's rules for %s", async (commandType) => {
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === commandType)
      .map((rule) => rule.requiredRole)
      .sort();
    expect(catalog.length).toBeGreaterThan(0);
    expect(await rolesFor(withStock, commandType)).toEqual(catalog);
    expect(await rolesFor(withoutStock, commandType)).toEqual(catalog);
  });

  it("gives every existing workspace the STOCK_PURCHASE category a new one gets", async () => {
    const preset = corePack.categories.find((category) => category.code === "STOCK_PURCHASE");
    expect(preset).toBeDefined();
    for (const workspaceId of [withStock, withoutStock]) {
      const rows = (
        await pool.query(
          `SELECT kind, label_fr, label_en, profitability_layer, evidence_policy, active FROM categories
           WHERE workspace_id = $1 AND code = 'STOCK_PURCHASE'`,
          [workspaceId],
        )
      ).rows;
      expect(rows).toEqual([
        {
          kind: preset!.kind,
          label_fr: preset!.labelFr,
          label_en: preset!.labelEn,
          profitability_layer: preset!.profitabilityLayer,
          evidence_policy: preset!.evidencePolicy,
          active: true,
        },
      ]);
    }
  });

  it("keeps the ledger append-only and the bucket writable for the runtime role", async () => {
    const privileges = (
      await pool.query(
        `SELECT
           has_table_privilege('routiq_app', 'stock_movements', 'INSERT') AS movements_insert,
           has_table_privilege('routiq_app', 'stock_movements', 'UPDATE') AS movements_update,
           has_table_privilege('routiq_app', 'stock_movements', 'DELETE') AS movements_delete,
           has_table_privilege('routiq_app', 'stock_buckets', 'UPDATE') AS buckets_update,
           has_table_privilege('routiq_app', 'stock_buckets', 'DELETE') AS buckets_delete`,
      )
    ).rows[0];
    expect(privileges).toEqual({
      movements_insert: true,
      movements_update: false,
      movements_delete: false,
      buckets_update: true,
      buckets_delete: false,
    });
  });

  it("adds nothing when the file runs again", async () => {
    const journal = JSON.parse(await readFile(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    const tag = journal.entries.find((entry) => entry.tag.endsWith(TAG_SUFFIX))!.tag;
    const fileSql = await readFile(join(MIGRATIONS, `${tag}.sql`), "utf8");
    const count = async () =>
      (
        await pool.query<{ rules: number; categories: number }>(
          `SELECT
             (SELECT count(*)::int FROM approval_rules WHERE command_type = ANY($1)) AS rules,
             (SELECT count(*)::int FROM categories WHERE code = 'STOCK_PURCHASE') AS categories`,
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
