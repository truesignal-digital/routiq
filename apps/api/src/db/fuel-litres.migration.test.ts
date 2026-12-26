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
const MIGRATION_0067 = join(MIGRATIONS, "0067_fuel_litres.sql");

type FuelType = { code: string; label_fr: string; label_en: string; active: boolean };

/**
 * 0067 against workspaces provisioned before it, the path a deployed box
 * takes: migrated to 0066 from a truncated journal, seeded, then brought
 * forward by the real migrator. Its own database inside the suite's container
 * (guard T1): the backfill writes to every workspace, and the shared database
 * holds other files' workspaces.
 */
describe("migration 0067 on workspaces that predate it", () => {
  const databaseName = `pre0067_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;
  let secondRun: { before: unknown; after: unknown };

  const ws = randomUUID();
  const ownWs = randomUUID();
  const branch = randomUUID();
  const principal = randomUUID();
  const command = randomUUID();
  const category = randomUUID();
  const asset = randomUUID();
  const posted = randomUUID();

  async function query<T>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await pool.query(text, values)).rows as T[];
  }

  const fuelTypes = (workspaceId: string) =>
    query<FuelType>(
      `SELECT code, label_fr, label_en, active FROM categories
       WHERE workspace_id = $1 AND kind = 'FUEL_TYPE' ORDER BY code`,
      [workspaceId],
    );
  const everything = async () => ({
    categories: await query(`SELECT * FROM categories ORDER BY workspace_id, kind, code`),
    assets: await query(`SELECT * FROM assets ORDER BY id`),
    entries: await query(`SELECT * FROM financial_entries ORDER BY id`),
  });

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    // The forced DROP DATABASE in afterAll can reach a client mid-close.
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-pre0067-"));
    await cp(MIGRATIONS, truncatedFolder, { recursive: true });
    const journalPath = join(truncatedFolder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 66);
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: truncatedFolder });

    // One workspace without fuel types, holding a truck and a posted fuel
    // expense, and one that already keeps its own list: DIESEL under its own
    // name and switched off, and a type the starting list does not have.
    await pool.query(`
      BEGIN;
      INSERT INTO workspaces (id, slug, name) VALUES
        ('${ws}', 'pre-0067-${ws.slice(0, 8)}', 'Transports Pré-0067'),
        ('${ownWs}', 'pre-0067-${ownWs.slice(0, 8)}', 'Flotte maison');
      INSERT INTO branches (id, workspace_id, code, name) VALUES ('${branch}', '${ws}', 'DLA', 'Douala');
      INSERT INTO principals (id, principal_type, display_name) VALUES ('${principal}', 'HUMAN', 'Finance');
      INSERT INTO memberships (workspace_id, principal_id, role, all_branches) VALUES ('${ws}', '${principal}', 'FINANCE', true);
      INSERT INTO commands (id, workspace_id, command_type, origin, status, initiated_by_principal_id, idempotency_key, payload) VALUES
        ('${command}', '${ws}', 'record-expense', 'HUMAN_UI', 'EXECUTED', '${principal}', 'seed-1', '{}');
      INSERT INTO categories (id, workspace_id, kind, code, label_fr, label_en, profitability_layer) VALUES
        ('${category}', '${ws}', 'EXPENSE_CATEGORY', 'FUEL', 'Carburant', 'Fuel', 'DIRECT');
      INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, active) VALUES
        ('${ownWs}', 'FUEL_TYPE', 'DIESEL', 'Gazole routier', 'Road diesel', false),
        ('${ownWs}', 'FUEL_TYPE', 'LPG', 'GPL', 'LPG', true);
      INSERT INTO assets (id, workspace_id, branch_id, asset_code, asset_class_code, template_code, created_by_command_id) VALUES
        ('${asset}', '${ws}', '${branch}', 'VH003', 'TRUCK', 'TRUCKING', '${command}');
      INSERT INTO financial_entries (id, workspace_id, entry_number, direction, category_id, economic_date, branch_id,
        amount_minor, payment_method, status, created_by_command_id) VALUES
        ('${posted}', '${ws}', 'DEP-1', 'EXPENSE', '${category}', '2026-12-10', '${branch}', 290000, 'CASH', 'POSTED', '${command}');
      INSERT INTO financial_postings (id, workspace_id, financial_entry_id, line_no, economic_date, direction,
        category_id, branch_id, asset_id, amount_minor, created_by_command_id) VALUES
        ('${randomUUID()}', '${ws}', '${posted}', 1, '2026-12-10', 'EXPENSE', '${category}', '${branch}', '${asset}', 290000, '${command}');
      COMMIT;
    `);

    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });

    const before = await everything();
    const statements = (await readFile(MIGRATION_0067, "utf8"))
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    for (const statement of statements) await pool.query(statement);
    secondRun = { before, after: await everything() };
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  it("gives an existing workspace the fuel types exactly as a new workspace is provisioned", async () => {
    const provisioned = corePack.categories
      .filter((type) => type.kind === "FUEL_TYPE")
      .map((type) => ({
        code: type.code,
        label_fr: type.labelFr,
        label_en: type.labelEn,
        active: type.active ?? true,
      }))
      .sort((left, right) => left.code.localeCompare(right.code));
    expect(provisioned.map((type) => type.code)).toEqual(["DIESEL", "OTHER", "PETROL"]);
    expect(await fuelTypes(ws)).toEqual(provisioned);
  });

  it("keeps the fuel types a workspace already had and adds only the missing ones", async () => {
    expect(await fuelTypes(ownWs)).toEqual([
      { code: "DIESEL", label_fr: "Gazole routier", label_en: "Road diesel", active: false },
      { code: "LPG", label_fr: "GPL", label_en: "LPG", active: true },
      { code: "OTHER", label_fr: "Autre", label_en: "Other", active: true },
      { code: "PETROL", label_fr: "Essence", label_en: "Petrol", active: true },
    ]);
  });

  it("leaves litres, fuel type and tank size not recorded on what was there", async () => {
    expect(await query(`SELECT litres FROM financial_entries WHERE id = $1`, [posted])).toEqual([{ litres: null }]);
    expect(await query(`SELECT fuel_type_code, tank_litres FROM assets WHERE id = $1`, [asset])).toEqual([
      { fuel_type_code: null, tank_litres: null },
    ]);
  });

  it("refuses litres added to an entry posted before it", async () => {
    await expect(pool.query(`UPDATE financial_entries SET litres = 350 WHERE id = $1`, [posted])).rejects.toThrow(
      /immutable once decided/,
    );
  });

  it("finds nothing to do on a second run", () => {
    expect(secondRun.after).toEqual(secondRun.before);
  });
});
