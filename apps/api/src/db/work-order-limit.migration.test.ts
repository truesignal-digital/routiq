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

/**
 * 0066 on workspaces as 0065 left them: an order above 100 000 FCFA now waits,
 * except Direction's own, and a workspace that set its own limit keeps it.
 * Its own database inside the suite's container (guard T1).
 */
describe("0066 a work order above the limit waits", () => {
  const databaseName = `pre0066_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let adminPool: pg.Pool;
  let pool: pg.Pool;
  let truncatedFolder: string;

  const catalogWs = randomUUID();
  const citedWs = randomUUID();
  const ownLimitWs = randomUUID();
  const branchLimitWs = randomUUID();
  const directorOnlyWs = randomUUID();
  const citedRule = randomUUID();

  interface RuleOptions {
    id?: string;
    amountMax?: number;
    branchId?: string;
  }

  async function rule(workspaceId: string, commandType: string, role: string, options: RuleOptions = {}) {
    await pool.query(
      `INSERT INTO approval_rules (id, workspace_id, command_type, amount_max_minor, branch_id, required_role)
       VALUES (COALESCE($1, gen_random_uuid()), $2, $3, $4, $5, $6)`,
      [options.id ?? null, workspaceId, commandType, options.amountMax ?? null, options.branchId ?? null, role],
    );
  }

  async function rules(workspaceId: string, commandType = "create-work-order"): Promise<string[]> {
    const { rows } = await pool.query<{ required_role: string; amount: string | null; branch_id: string | null }>(
      `SELECT required_role, amount_max_minor::text AS amount, branch_id FROM approval_rules
       WHERE workspace_id = $1 AND command_type = $2`,
      [workspaceId, commandType],
    );
    return rows
      .map((row) => `${row.required_role}:${row.amount ?? "*"}${row.branch_id === null ? "" : "@branch"}`)
      .sort();
  }

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    pool.on("error", () => {});

    truncatedFolder = await mkdtemp(join(tmpdir(), "routiq-pre0066-"));
    await cp(MIGRATIONS, truncatedFolder, { recursive: true });
    const journalPath = join(truncatedFolder, "meta", "_journal.json");
    const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 65);
    await writeFile(journalPath, JSON.stringify(journal));
    await migrate(drizzle(pool), { migrationsFolder: truncatedFolder });

    for (const [id, slug] of [
      [catalogWs, "catalog"],
      [citedWs, "cited"],
      [ownLimitWs, "own"],
      [branchLimitWs, "branch"],
      [directorOnlyWs, "director"],
    ] as const) {
      await pool.query(`INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`, [
        id,
        `pre0066-${slug}-${id.slice(0, 8)}`,
      ]);
    }

    for (const role of ["DIRECTOR", "ADMIN", "TECHNICIAN"]) {
      await rule(catalogWs, "create-work-order", role);
      await rule(catalogWs, "complete-work-order", role);
      await rule(branchLimitWs, "create-work-order", role);
      await rule(citedWs, "create-work-order", role, role === "TECHNICIAN" ? { id: citedRule } : {});
    }
    await rule(directorOnlyWs, "create-work-order", "DIRECTOR");

    // A receipt cites the Technician's rule: it approved an order before the limit.
    const operator = randomUUID();
    await pool.query(`INSERT INTO principals (id, principal_type, display_name) VALUES ($1, 'HUMAN', 'Operator')`, [
      operator,
    ]);
    await pool.query(
      `INSERT INTO memberships (workspace_id, principal_id, role, all_branches) VALUES ($1, $2, 'TECHNICIAN', true)`,
      [citedWs, operator],
    );
    await pool.query(
      `INSERT INTO commands (id, workspace_id, command_type, origin, status, initiated_by_principal_id, idempotency_key, payload, approval_outcome, approval_rule_id)
       VALUES ($1, $2, 'create-work-order', 'HUMAN_UI', 'EXECUTED', $3, 'order-1', '{}', 'AUTO_APPROVED', $4)`,
      [randomUUID(), citedWs, operator, citedRule],
    );

    // The company set 250 000 itself, as update-approval-threshold leaves it.
    await rule(ownLimitWs, "create-work-order", "DIRECTOR");
    for (const role of ["DIRECTOR", "ADMIN", "TECHNICIAN"]) {
      await rule(ownLimitWs, "create-work-order", role, { amountMax: 250_000 });
    }

    const branchId = randomUUID();
    await pool.query(`INSERT INTO branches (id, workspace_id, code, name) VALUES ($1, $2, 'DLA', 'Douala')`, [
      branchId,
      branchLimitWs,
    ]);
    await rule(branchLimitWs, "create-work-order", "TECHNICIAN", { amountMax: 40_000, branchId });

    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS });
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool?.end();
    if (truncatedFolder) await rm(truncatedFolder, { recursive: true, force: true });
  });

  const LIMITED = ["ADMIN:100000", "DIRECTOR:*", "DIRECTOR:100000", "TECHNICIAN:100000"];

  it("gives an existing workspace the rules a new one is provisioned with", async () => {
    expect(await rules(catalogWs)).toEqual(LIMITED);
    const provisioned = corePack.approvalRules
      .filter((candidate) => candidate.commandType === "create-work-order")
      .map((candidate) => `${candidate.requiredRole}:${candidate.amountMaxMinor ?? "*"}`)
      .sort();
    expect(provisioned).toEqual(LIMITED);
  });

  it("leaves finishing a work order without a limit", async () => {
    expect(await rules(catalogWs, "complete-work-order")).toEqual(["ADMIN:*", "DIRECTOR:*", "TECHNICIAN:*"]);
  });

  it("does not touch a workspace that set its own limit, for the company or for one branch", async () => {
    expect(await rules(ownLimitWs)).toEqual(["ADMIN:250000", "DIRECTOR:*", "DIRECTOR:250000", "TECHNICIAN:250000"]);
    expect(await rules(branchLimitWs)).toEqual(["ADMIN:*", "DIRECTOR:*", "TECHNICIAN:*", "TECHNICIAN:40000@branch"]);
  });

  it("bounds a rule a receipt cites in place", async () => {
    const { rows } = await pool.query(
      `SELECT amount_max_minor::text AS amount, row_version FROM approval_rules WHERE id = $1`,
      [citedRule],
    );
    expect(rows).toEqual([{ amount: "100000", row_version: 2 }]);
    expect(await rules(citedWs)).toEqual(LIMITED);
  });

  it("never gives a role a rule it did not have", async () => {
    expect(await rules(directorOnlyWs)).toEqual(["DIRECTOR:*", "DIRECTOR:100000"]);
  });

  it("changes nothing when it runs a second time", async () => {
    await pool.query(await readFile(join(MIGRATIONS, "0066_work_order_limit.sql"), "utf8"));
    expect(await rules(catalogWs)).toEqual(LIMITED);
    expect(await rules(directorOnlyWs)).toEqual(["DIRECTOR:*", "DIRECTOR:100000"]);
  });
});
