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
const TAG_SUFFIX = "_stock_issues";
const COMMANDS = ["issue-stock", "return-stock"] as const;

/**
 * Migration 0056 (Stock issues, #758) on workspaces that predate it: each gets
 * the catalog's rules for issue-stock and return-stock and the "Pièces"
 * expense category, the same as a new workspace's; every existing entry is
 * ORDINARY; a second run adds nothing. Located by tag, so a renumber does not
 * break it. Its own database inside the suite's container (guard T1).
 */
describe("stock issues migration", () => {
  const databaseName = `stocki_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-stock-issues-"));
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
      await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [id, `stocki-${id.slice(0, 8)}`]);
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

  it("gives every existing workspace the PARTS category a new one gets", async () => {
    const preset = corePack.categories.find((category) => category.code === "PARTS");
    expect(preset).toBeDefined();
    for (const workspaceId of [withStock, withoutStock]) {
      const rows = (
        await pool.query(
          `SELECT kind, label_fr, label_en, profitability_layer, evidence_policy, active FROM categories
           WHERE workspace_id = $1 AND code = 'PARTS'`,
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

  it("makes every entry ORDINARY, and lets only an allocation be worth 0", async () => {
    const column = (
      await pool.query(
        `SELECT column_default, is_nullable FROM information_schema.columns
         WHERE table_name = 'financial_entries' AND column_name = 'entry_kind'`,
      )
    ).rows[0];
    expect(column).toEqual({ column_default: "'ORDINARY'::text", is_nullable: "NO" });
    const definitions = (
      await pool.query<{ conname: string; def: string }>(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
         WHERE conrelid = 'financial_entries'::regclass
           AND conname IN ('financial_entries_amount_nonzero_ck', 'financial_entries_allocation_ck')
         ORDER BY conname`,
      )
    ).rows;
    expect(definitions.map((row) => row.conname)).toEqual([
      "financial_entries_allocation_ck",
      "financial_entries_amount_nonzero_ck",
    ]);
    expect(definitions[1]!.def).toContain("'ALLOCATION'");
    expect(definitions[0]!.def).toContain("amount_minor = 0");
    // An allocation pays no supplier (0053's party_id), so supplier spend
    // can never count one.
    expect(definitions[0]!.def).toContain("party_id IS NULL");
  });

  it("keeps 0053's party_id immutable in the guard that adds entry_kind", async () => {
    const body = (
      await pool.query<{ src: string }>(
        `SELECT prosrc AS src FROM pg_proc WHERE proname = 'guard_financial_entry_update'`,
      )
    ).rows[0]!.src;
    expect(body).toContain("NEW.party_id");
    expect(body).toContain("NEW.entry_kind");
  });

  it("lets an issue take several returns while a receipt is still reversed at most once", async () => {
    const index = (
      await pool.query<{ def: string }>(
        `SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index
         WHERE indexrelid = 'stock_movements_reverses_uq'::regclass`,
      )
    ).rows[0];
    expect(index?.def).toContain("UNIQUE");
    expect(index?.def).toContain("'RECEIPT_REVERSAL'");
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
             (SELECT count(*)::int FROM categories WHERE code = 'PARTS') AS categories`,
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
