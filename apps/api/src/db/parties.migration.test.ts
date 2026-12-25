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
const TAG_SUFFIX = "_parties";
const COMMANDS = ["register-supplier", "update-supplier"] as const;

/**
 * Migration 0053 (suppliers, ADR-0016) on a workspace that predates it: every
 * role the catalog names gets its rule for the supplier commands, parties
 * are tenant-keyed and refuse a second active party with the same normalized
 * name, and a second run adds nothing. Located by tag, so a renumber does not
 * break it. Its own database inside the suite's container (guard T1).
 */
describe("parties migration", () => {
  const databaseName = `parties_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const principalId = randomUUID();

  async function command(inWorkspace: string): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO commands (id, workspace_id, command_type, origin, status, initiated_by_principal_id, idempotency_key, payload, approval_outcome)
       VALUES ($1, $2, 'register-supplier', 'HUMAN_UI', 'EXECUTED', $3, $4, '{}', 'AUTO_APPROVED')`,
      [id, inWorkspace, principalId, `idem-${id}`],
    );
    return id;
  }

  async function party(inWorkspace: string, commandId: string, name: string, active = true): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO parties (id, workspace_id, display_name, normalized_name, supplier_kind, active, created_by_command_id)
       VALUES ($1, $2, $3, lower($3), 'GARAGE', $4, $5)`,
      [id, inWorkspace, name, active, commandId],
    );
    return id;
  }

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-parties-"));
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

    for (const id of [workspaceId, otherWorkspaceId]) {
      await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [
        id,
        `parties-${id.slice(0, 8)}`,
      ]);
    }
    await pool.query(`INSERT INTO principals (id, principal_type, display_name) VALUES ($1, 'HUMAN', 'Awa')`, [
      principalId,
    ]);
    for (const id of [workspaceId, otherWorkspaceId]) {
      await pool.query(
        `INSERT INTO memberships (workspace_id, principal_id, role, all_branches) VALUES ($1, $2, 'DIRECTOR', true)`,
        [id, principalId],
      );
    }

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

  it.each(COMMANDS)("gives an existing workspace the catalog's rules for %s", async (commandType) => {
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === commandType)
      .map((rule) => rule.requiredRole)
      .sort();
    expect(catalog.length).toBeGreaterThan(0);
    expect(await rolesFor(commandType)).toEqual(catalog);
  });

  it("refuses a second active party with the same normalized name, and frees the name on deactivation", async () => {
    const commandId = await command(workspaceId);
    const first = await party(workspaceId, commandId, "Garage Central");
    await expect(party(workspaceId, commandId, "Garage Central")).rejects.toThrow(/parties_ws_active_name_uq/);
    await pool.query(`UPDATE parties SET active = false WHERE id = $1`, [first]);
    await expect(party(workspaceId, commandId, "Garage Central")).resolves.toBeDefined();
    // Another workspace has its own names.
    await expect(party(otherWorkspaceId, await command(otherWorkspaceId), "Garage Central")).resolves.toBeDefined();
  });

  it("refuses a supplier kind that is no category code", async () => {
    const commandId = await command(workspaceId);
    await expect(
      pool.query(
        `INSERT INTO parties (id, workspace_id, display_name, normalized_name, supplier_kind, created_by_command_id)
         VALUES ($1, $2, 'X', 'x', 'une boulangerie', $3)`,
        [randomUUID(), workspaceId, commandId],
      ),
    ).rejects.toThrow(/parties_supplier_kind_ck/);
  });

  it("keys every reference by tenant: a party names its own workspace's command, an entry its own workspace's party", async () => {
    const foreignCommand = await command(otherWorkspaceId);
    await expect(party(workspaceId, foreignCommand, "Total Akwa")).rejects.toThrow(/parties_ws_created_by_command_fk/);

    const { rows } = await pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = 'financial_entries_ws_party_fk' AND conrelid = 'financial_entries'::regclass`,
    );
    expect(rows.map((row) => row.def)).toEqual([
      "FOREIGN KEY (workspace_id, party_id) REFERENCES parties(workspace_id, id)",
    ]);
  });

  it("keeps parties behind row-level security and grants the app no delete", async () => {
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'parties'`,
    );
    expect(rls.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const privileges = await pool.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE table_name = 'parties' AND grantee = 'routiq_app'`,
    );
    expect(privileges.rows.map((row) => row.privilege_type).sort()).toEqual(["INSERT", "SELECT", "UPDATE"]);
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
});
