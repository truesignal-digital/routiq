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
const TAG_SUFFIX = "_company_logo";
const COMMANDS = ["update-company-details", "set-company-logo", "remove-company-logo", "set-company-colour"] as const;

/**
 * Migration 0070 (#889) on a workspace that predates it: Direction and the
 * Administrators get the catalog's rule for each command, the files already
 * stored stay evidence, and a second run adds nothing. Located by tag, so a
 * renumber does not break it. Its own database (guard T1).
 */
describe("company logo migration", () => {
  const databaseName = `complogo_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  const workspaceId = randomUUID();
  const receiptId = randomUUID();
  let principalId: string;

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-complogo-"));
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
      `complogo-${workspaceId.slice(0, 8)}`,
    ]);
    principalId = (
      await pool.query<{ id: string }>(
        `INSERT INTO principals (principal_type, display_name) VALUES ('HUMAN', 'Direction') RETURNING id`,
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO source_artifacts (id, workspace_id, storage_key, sha256, mime_type, size_bytes, uploaded_by_principal_id)
       VALUES ($1, $2, 'ws/receipt', 'sha', 'image/jpeg', 10, $3)`,
      [receiptId, workspaceId, principalId],
    );

    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  async function rolesFor(commandType: string): Promise<string[]> {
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

  it.each(COMMANDS)("gives an existing workspace the catalog's workspace-wide rules for %s", async (commandType) => {
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === commandType)
      .map((rule) => rule.requiredRole)
      .sort();
    expect(catalog).toEqual(["ADMIN", "DIRECTOR"]);
    expect(await rolesFor(commandType)).toEqual(catalog);
  });

  it("adds nothing when the file runs again", async () => {
    const journal = JSON.parse(await readFile(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    const tag = journal.entries.find((entry) => entry.tag.endsWith(TAG_SUFFIX))!.tag;
    const fileSql = await readFile(join(MIGRATIONS, `${tag}.sql`), "utf8");
    const count = async () =>
      (
        await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM approval_rules
           WHERE workspace_id = $1 AND command_type = ANY($2)`,
          [workspaceId, [...COMMANDS]],
        )
      ).rows[0]!.n;
    const before = await count();
    for (const statement of fileSql.split("--> statement-breakpoint")) {
      await pool.query(statement);
    }
    expect(await count()).toBe(before);
  });

  it("keeps a stored file as evidence, and refuses a logo without its measures", async () => {
    const { rows } = await pool.query(
      `SELECT purpose, image_width, image_height, logo_ground FROM source_artifacts WHERE id = $1`,
      [receiptId],
    );
    expect(rows).toEqual([{ purpose: null, image_width: null, image_height: null, logo_ground: null }]);
    await expect(
      pool.query(
        `INSERT INTO source_artifacts (id, workspace_id, storage_key, sha256, mime_type, size_bytes, uploaded_by_principal_id, purpose)
         VALUES ($1, $2, 'ws/logo', 'sha', 'image/webp', 10, $3, 'COMPANY_LOGO')`,
        [randomUUID(), workspaceId, principalId],
      ),
    ).rejects.toMatchObject({ constraint: "source_artifacts_logo_ck" });
  });
});
