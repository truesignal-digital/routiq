import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { corePack } from "../provisioning/packs/core.js";

const MIGRATIONS = fileURLToPath(new URL("../../drizzle", import.meta.url));
const TAG_SUFFIX = "_repair_payments";
const COMMANDS = ["record-payment", "reverse-payment"] as const;

/**
 * Payments for repairs (#891, ADR-0019) on a workspace that predates them: it
 * gets the catalog's rules for the two commands, an expense recorded before
 * stays without an answer, and the database keeps each answer to its own
 * columns. Located by tag, so a renumber does not break it. Its own database,
 * which goes with the suite's container (guard T1).
 */
describe("repair payments migration", () => {
  let pool: pg.Pool;
  const ws = randomUUID();
  const branch = randomUUID();
  const principal = randomUUID();
  const category = randomUUID();
  const command = randomUUID();
  const oldEntry = randomUUID();

  async function run(tag: string) {
    const file = await readFile(join(MIGRATIONS, `${tag}.sql`), "utf8");
    for (const statement of file.split("--> statement-breakpoint")) await pool.query(statement);
  }

  async function tags(): Promise<{ before: string[]; own: string }> {
    const journal = JSON.parse(await readFile(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
      entries: Array<{ tag: string }>;
    };
    const every = journal.entries.map((entry) => entry.tag);
    const index = every.findIndex((tag) => tag.endsWith(TAG_SUFFIX));
    expect(index).toBeGreaterThan(0);
    return { before: every.slice(0, index), own: every[index]! };
  }

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    const databaseName = `repairpay_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const adminPool = new pg.Pool({ connectionString: ownerUrl });
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    await adminPool.end();
    const url = new URL(ownerUrl);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });

    const { before, own } = await tags();
    for (const tag of before) await run(tag);
    await pool.query(`
      BEGIN;
      INSERT INTO workspaces (id, slug, name) VALUES ('${ws}', 'repairpay-${ws.slice(0, 8)}', 'Transports Avant');
      INSERT INTO branches (id, workspace_id, code, name) VALUES ('${branch}', '${ws}', 'DLA', 'Douala');
      INSERT INTO principals (id, principal_type, display_name) VALUES ('${principal}', 'HUMAN', 'Hervé');
      INSERT INTO memberships (id, workspace_id, principal_id, role, all_branches) VALUES ('${randomUUID()}', '${ws}', '${principal}', 'FINANCE', true);
      INSERT INTO categories (id, workspace_id, kind, code, label_fr, label_en, profitability_layer)
        VALUES ('${category}', '${ws}', 'EXPENSE_CATEGORY', 'REPAIRS', 'Réparations', 'Repairs', 'DIRECT');
      INSERT INTO commands (id, workspace_id, command_type, origin, status, initiated_by_principal_id, idempotency_key, payload)
        VALUES ('${command}', '${ws}', 'record-expense', 'HUMAN_UI', 'EXECUTED', '${principal}', 'seed-1', '{}');
      ${entrySql(oldEntry, "DLA-2026-00001", "CASH")}
      COMMIT;
    `);
    await run(own);
  });

  afterAll(async () => {
    await pool?.end();
  });

  function entrySql(id: string, number: string, method: string): string {
    return `
      INSERT INTO financial_entries (id, workspace_id, entry_number, direction, category_id, economic_date, branch_id,
        amount_minor, payment_method, status, created_by_command_id)
      VALUES ('${id}', '${ws}', '${number}', 'EXPENSE', '${category}', '2026-09-15', '${branch}',
        25000, '${method}', 'POSTED', '${command}');
      INSERT INTO financial_postings (id, workspace_id, financial_entry_id, line_no, economic_date, direction,
        category_id, branch_id, amount_minor, created_by_command_id)
      VALUES ('${randomUUID()}', '${ws}', '${id}', 1, '2026-09-15', 'EXPENSE', '${category}', '${branch}', 25000, '${command}');`;
  }

  async function settle(columns: Record<string, string | number>): Promise<string> {
    const id = randomUUID();
    const row = { id, workspace_id: ws, branch_id: branch, currency: "XAF", created_by_command_id: command, ...columns };
    await pool.query(
      `INSERT INTO expense_settlements (${Object.keys(row).join(", ")})
       VALUES (${Object.keys(row).map((_, index) => `$${index + 1}`).join(", ")})`,
      Object.values(row),
    );
    return id;
  }

  it.each(COMMANDS)("gives an existing workspace the catalog's rules for %s", async (commandType) => {
    const catalog = corePack.approvalRules
      .filter((rule) => rule.commandType === commandType)
      .map((rule) => rule.requiredRole)
      .sort();
    expect(catalog.length).toBeGreaterThan(0);
    const { rows } = await pool.query<{ required_role: string }>(
      `SELECT required_role FROM approval_rules
       WHERE workspace_id = $1 AND command_type = $2 AND category_code IS NULL AND branch_id IS NULL
         AND amount_min_minor IS NULL AND amount_max_minor IS NULL`,
      [ws, commandType],
    );
    expect(rows.map((row) => row.required_role).sort()).toEqual(catalog);
  });

  it("leaves an expense recorded before without an answer", async () => {
    const { rows } = await pool.query(
      `SELECT payment_method, settlement_id FROM financial_entries WHERE id = $1`,
      [oldEntry],
    );
    expect(rows).toEqual([{ payment_method: "CASH", settlement_id: null }]);
  });

  it("takes an unpaid expense only with the answer that says who is owed", async () => {
    await expect(pool.query(entrySql(randomUUID(), "DLA-2026-00002", "ON_ACCOUNT"))).rejects.toThrow(/on_account_ck/);
  });

  it("never lets an expense gain or change its answer", async () => {
    const settlementId = await settle({ paid_by: "PERSON" });
    await expect(
      pool.query(`UPDATE financial_entries SET settlement_id = $1 WHERE id = $2`, [settlementId, oldEntry]),
    ).rejects.toThrow(/immutable/);
  });

  it("keeps each answer to its own columns", async () => {
    await settle({ paid_by: "CASH_DESK", cash_given_minor: 40_000 });
    await settle({ paid_by: "NOT_PAID", payee_name: "Garage Akwa" });
    for (const wrong of [
      { paid_by: "CASH_DESK" },
      { paid_by: "PERSON", cash_given_minor: 40_000 },
      { paid_by: "PERSON", payee_name: "Garage Akwa" },
      { paid_by: "OUR_STORE" },
    ]) {
      await expect(settle(wrong)).rejects.toThrow(/values_ck/);
    }
  });

  it("takes a payment below zero only as a cancellation with its reason", async () => {
    const settlementId = await settle({ paid_by: "PERSON" });
    const insert = (id: string, amountMinor: number, reverses: string | null, reason: string | null) =>
      pool.query(
        `INSERT INTO payments (id, workspace_id, branch_id, settlement_id, direction, amount_minor, currency, method,
           paid_on, counts_on, reverses_payment_id, reversal_reason_code, created_by_command_id)
         VALUES ($1, $2, $3, $4, 'OUT', $5, 'XAF', 'CASH', '2026-09-20', '2026-09-20', $6, $7, $8)`,
        [id, ws, branch, settlementId, amountMinor, reverses, reason, command],
      );
    const paid = randomUUID();
    await insert(paid, 25_000, null, null);
    await expect(insert(randomUUID(), -25_000, null, null)).rejects.toThrow(/values_ck/);
    await expect(insert(randomUUID(), -25_000, paid, null)).rejects.toThrow(/values_ck/);
    await insert(randomUUID(), -25_000, paid, "WRONG_DETAILS");
    await expect(insert(randomUUID(), -25_000, paid, "WRONG_DETAILS")).rejects.toThrow(/payments_reverses_uq/);
  });

  it("adds nothing when the file runs again", async () => {
    const count = async () =>
      (await pool.query(`SELECT count(*)::int AS rules FROM approval_rules WHERE command_type = ANY($1)`, [[...COMMANDS]]))
        .rows[0];
    const before = await count();
    await run((await tags()).own);
    expect(await count()).toEqual(before);
  });
});
