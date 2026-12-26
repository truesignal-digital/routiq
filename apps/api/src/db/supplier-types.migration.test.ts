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
const TAG_SUFFIX = "_supplier_types";

/**
 * 0071 (#888) on companies that already have suppliers: every supplier keeps
 * the type it had, each of the four types becomes a category the company can
 * reword, and a second run changes nothing. Its own database inside the
 * suite's container (guard T1). Located by tag, so a renumber does not break it.
 */
describe("supplier types migration", () => {
  const databaseName = `supplier_types_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const KINDS = ["FUEL_STATION", "GARAGE", "OTHER", "PARTS_SELLER"];
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  let fileSql: string;
  const workspaceId = randomUUID();
  const principalId = randomUUID();
  const commandId = randomUUID();

  const suppliers = async () =>
    (
      await pool.query(
        `SELECT id, display_name, supplier_kind, phone, active, row_version, contact_name, town FROM parties ORDER BY supplier_kind`,
      )
    ).rows as Array<Record<string, unknown>>;

  const types = async () =>
    (
      await pool.query(
        `SELECT code, label_fr AS "labelFr", label_en AS "labelEn", active FROM categories
         WHERE workspace_id = $1 AND kind = 'SUPPLIER_TYPE' ORDER BY code`,
        [workspaceId],
      )
    ).rows as Array<Record<string, unknown>>;

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-supplier-types-"));
    await cp(MIGRATIONS, truncatedFolder, { recursive: true });
    const journalPath = join(truncatedFolder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const own = journal.entries.find((entry) => entry.tag.endsWith(TAG_SUFFIX))!;
    fileSql = await readFile(join(MIGRATIONS, `${own.tag}.sql`), "utf8");
    journal.entries = journal.entries.filter((entry) => entry.idx < own.idx);
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: truncatedFolder });

    await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, 'pre-0071', 'Transports Ngwa')`, [workspaceId]);
    await pool.query(`INSERT INTO principals (id, principal_type, display_name) VALUES ($1, 'HUMAN', 'Awa')`, [principalId]);
    await pool.query(
      `INSERT INTO memberships (workspace_id, principal_id, role, all_branches) VALUES ($1, $2, 'DIRECTOR', true)`,
      [workspaceId, principalId],
    );
    await pool.query(
      `INSERT INTO commands (id, workspace_id, command_type, origin, status, initiated_by_principal_id, idempotency_key, payload, approval_outcome)
       VALUES ($1, $2, 'register-supplier', 'HUMAN_UI', 'EXECUTED', $3, 'k', '{}', 'AUTO_APPROVED')`,
      [commandId, workspaceId, principalId],
    );
    for (const kind of KINDS) {
      await pool.query(
        `INSERT INTO parties (id, workspace_id, display_name, normalized_name, supplier_kind, phone, active, row_version, created_by_command_id)
         VALUES ($1, $2, $3, lower($3), $3, '699', $4, 3, $5)`,
        [randomUUID(), workspaceId, kind, kind !== "OTHER", commandId],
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

  it("keeps every supplier exactly as it was, with empty contact details", async () => {
    expect((await suppliers()).map(({ id: _id, ...row }) => row)).toEqual(
      KINDS.map((kind) => ({
        display_name: kind,
        supplier_kind: kind,
        phone: "699",
        active: kind !== "OTHER",
        row_version: 3,
        contact_name: null,
        town: null,
      })),
    );
  });

  it("gives the company the four types a new company is provisioned with", async () => {
    const provisioned = corePack.categories
      .filter((category) => category.kind === "SUPPLIER_TYPE")
      .map(({ code, labelFr, labelEn, active }) => ({ code, labelFr, labelEn, active }))
      .sort((left, right) => left.code.localeCompare(right.code));
    expect(provisioned.map((type) => type.code)).toEqual(KINDS);
    expect(await types()).toEqual(provisioned);
  });

  it("changes nothing on a second run, a reworded type included", async () => {
    await pool.query(`UPDATE categories SET label_fr = 'Atelier' WHERE code = 'GARAGE' AND kind = 'SUPPLIER_TYPE'`);
    const before = { suppliers: await suppliers(), types: await types() };
    for (const statement of fileSql.split("--> statement-breakpoint")) await pool.query(statement);
    expect({ suppliers: await suppliers(), types: await types() }).toEqual(before);
  });
});
