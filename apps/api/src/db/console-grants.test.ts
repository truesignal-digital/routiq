import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dispatchCommand } from "../commands/dispatcher.js";
import { apiClient, seedActor } from "../test/client.js";
import { connectAsConsole } from "../test/console.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { asVendor, vendorOperator } from "../test/vendor.js";
import { platformDb } from "./platform.js";
import "../server.js";

const REFUSED = "42501";

interface Reach {
  /** Columns, or every column of the table. */
  read?: readonly string[] | "all";
  add?: true;
  change?: readonly string[];
  remove?: true;
}

/**
 * Everything `routiq_console` may touch (ADR-0020). The record's table decides
 * this list: a line added here without one there is a company's data leaking.
 */
const REACH: Record<string, Reach> = {
  "public.workspaces": { read: ["id", "slug", "name", "created_at"] },
  "public.branches": { read: ["id", "workspace_id", "code", "name", "active"] },
  "public.workspace_templates": { read: ["workspace_id", "preset_code", "enabled"] },
  "public.workspace_modules": {
    read: "all",
    add: true,
    change: ["enabled", "updated_by_command_id", "updated_at", "row_version"],
  },
  "public.commands": {
    read: [
      "id",
      "workspace_id",
      "command_type",
      "command_version",
      "scope",
      "status",
      "initiated_by_principal_id",
      "idempotency_key",
      "payload",
      "payload_hash",
      "result",
      "executed_at",
    ],
    add: true,
    change: ["result", "duration_ms"],
  },
  "public.audit_events": {
    read: [
      "id",
      "workspace_id",
      "command_id",
      "event_type",
      "actor_principal_id",
      "scope",
      "entity_type",
      "entity_id",
      "before_state",
      "after_state",
      "changed_fields",
      "occurred_at",
    ],
    add: true,
  },
  "platform.operators": {
    read: "all",
    change: [
      "password_hash",
      "totp_secret",
      "totp_last_step",
      "failed_attempts",
      "locked_until",
      "wrong_codes_at",
      "closed_at",
      "activated_at",
      "setup_token_hash",
      "setup_expires_at",
    ],
  },
  "platform.operator_challenges": { read: "all", add: true, remove: true },
  "platform.operator_sessions": { read: "all", add: true, change: ["ended_at"] },
  "platform.operator_events": { add: true },
};

interface ColumnRow {
  table: string;
  column: string;
  read: boolean;
  add: boolean;
  change: boolean;
  remove: boolean;
  other: boolean;
}

function sqlState(error: unknown): string | undefined {
  return (error as { cause?: { code?: string } }).cause?.code;
}

describe("routiq_console", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let own: ReturnType<typeof connectAsConsole>;
  let company: { id: string; slug: string };

  beforeAll(async () => {
    ctx = await createTestApp();
    own = connectAsConsole();

    const slug = `console-${randomUUID().slice(0, 8)}`;
    const provisioned = await asVendor(ctx.db, "provision-workspace", 3, {
      workspace: { id: randomUUID(), slug, name: "Transports Ngwa" },
      branches: [{ id: randomUUID(), code: "DLA", name: "Douala" }],
      admin: { id: randomUUID(), displayName: "Awa Ndongo", username: `awa-${slug}`, pin: "2468" },
      enabledPresets: ["TRUCKING"],
    });
    expect(provisioned.status, JSON.stringify(provisioned.body)).toBe(200);
    const id = (provisioned.body as { recordId: string }).recordId;
    company = { id, slug };

    const director = await seedActor(ctx.db, { workspaceId: id, role: "DIRECTOR" });
    const vehicle = await apiClient(ctx.app).send(director.token, "register-asset", {
      assetId: randomUUID(),
      assetCode: "LT-001",
      assetClassCode: "TRUCK",
      templateCode: "TRUCKING",
      branchCode: "DLA",
    });
    expect(vehicle.status, JSON.stringify(vehicle.body)).toBe(200);

    expect((await asVendor(ctx.db, "disable-module", 2, { workspaceSlug: slug, moduleCode: "MAINTENANCE" })).status).toBe(200);
    expect(
      (await asVendor(ctx.db, "set-template-preset", 2, { workspaceSlug: slug, presetCode: "PASSENGER_TRANSPORT", enabled: true }))
        .status,
    ).toBe(200);
  });

  afterAll(async () => {
    await own.pool.end();
    await ctx.close();
  });

  it("is an ordinary role that belongs to no other", async () => {
    const role = await ctx.db.execute(sql`
      select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication,
        exists (select from pg_auth_members m where m.member = r.oid) as "memberOfAnother"
      from pg_roles r where rolname = 'routiq_console'
    `);
    expect(role.rows).toEqual([
      {
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        memberOfAnother: false,
      },
    ]);
  });

  it("reaches the listed tables and columns and no others, new ones included", async () => {
    const columns = await ctx.db.execute(sql`
      select n.nspname || '.' || c.relname as "table", a.attname as "column",
        has_column_privilege('routiq_console', c.oid, a.attnum, 'SELECT') as "read",
        has_column_privilege('routiq_console', c.oid, a.attnum, 'INSERT') as "add",
        has_column_privilege('routiq_console', c.oid, a.attnum, 'UPDATE') as "change",
        has_table_privilege('routiq_console', c.oid, 'DELETE') as "remove",
        has_table_privilege('routiq_console', c.oid, 'TRUNCATE, TRIGGER, MAINTAIN')
          or has_column_privilege('routiq_console', c.oid, a.attnum, 'REFERENCES') as "other"
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      where a.attnum > 0 and not a.attisdropped
        and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'
      order by 1, a.attnum
    `);
    const rows = columns.rows as unknown as ColumnRow[];
    expect(new Set(rows.map((row) => row.table)).size).toBeGreaterThan(Object.keys(REACH).length);

    const tables = new Map<string, ColumnRow[]>();
    for (const row of rows) tables.set(row.table, [...(tables.get(row.table) ?? []), row]);
    for (const [table, held] of tables) {
      const allowed = REACH[table] ?? {};
      const names = held.map((row) => row.column);
      const which = (key: "read" | "add" | "change" | "remove" | "other") =>
        held.filter((row) => row[key]).map((row) => row.column).sort();
      expect(
        { read: which("read"), add: which("add"), change: which("change"), remove: which("remove"), other: which("other") },
        table,
      ).toEqual({
        read: [...(allowed.read === "all" ? names : (allowed.read ?? []))].sort(),
        add: allowed.add ? [...names].sort() : [],
        change: [...(allowed.change ?? [])].sort(),
        remove: allowed.remove ? [...names].sort() : [],
        other: [],
      });
    }
    expect(Object.keys(REACH).filter((table) => !tables.has(table))).toEqual([]);
  });

  it("has no function that runs with someone else's rights", async () => {
    const functions = await ctx.db.execute(sql`
      select p.oid::regprocedure::text as name from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')
        and has_function_privilege('routiq_console', p.oid, 'EXECUTE')
    `);
    expect(functions.rows).toEqual([]);
  });

  it.each([
    "select * from principals",
    "select display_name from principals",
    "select * from workspaces",
    "select status from workspaces",
    "select count(*) from assets",
    "select count(*) from activities",
    "select count(*) from financial_entries",
    "select count(*) from parties",
    "select count(*) from credentials",
    "select count(*) from sessions",
    "select kind from platform.operator_events",
    "insert into platform.operators (principal_id, username, display_name) values (gen_random_uuid(), 'x', 'x')",
    "update platform.operators set display_name = 'x'",
    "delete from platform.operators",
    "delete from platform.operator_sessions",
    "delete from audit_events",
    "update audit_events set event_type = 'x'",
    "delete from workspace_modules",
  ])("is refused: %s", async (statement) => {
    await expect(own.pool.query(statement)).rejects.toMatchObject({ code: REFUSED });
  });

  it("lists every company with its type, agencies and modules", async () => {
    const other = await seedWorkspace(ctx.db);
    const seen = await own.pool.query("select slug from workspaces where slug = any($1)", [
      [company.slug, other.workspace.slug],
    ]);
    expect(seen.rows).toHaveLength(2);
    const agencies = await own.pool.query("select code, name, active from branches where workspace_id = $1", [company.id]);
    expect(agencies.rows).toEqual([{ code: "DLA", name: "Douala", active: true }]);
    const types = await own.pool.query(
      "select preset_code from workspace_templates where workspace_id = $1 and enabled order by 1",
      [company.id],
    );
    expect(types.rows.map((row) => row.preset_code)).toEqual(["PASSENGER_TRANSPORT", "TRUCKING"]);
  });

  // The company's own rows stay out of sight even when a query borrows the
  // company app's way in, `app.workspace_id`.
  it.each([false, true])("sees only our own setup changes (app.workspace_id set: %s)", async (borrowed) => {
    const all = await ctx.db.execute(sql`
      select (select count(*)::int from commands where workspace_id = ${company.id}) as receipts,
        (select count(*)::int from audit_events where workspace_id = ${company.id}) as events
    `);
    const client = await own.pool.connect();
    try {
      await client.query("begin");
      if (borrowed) await client.query("select set_config('app.workspace_id', $1, true)", [company.id]);
      const receipts = await client.query("select command_type, scope from commands where workspace_id = $1", [company.id]);
      const events = await client.query(
        "select distinct event_type, entity_type, scope from audit_events where workspace_id = $1 order by event_type",
        [company.id],
      );
      await client.query("rollback");

      expect(receipts.rows).toEqual([{ command_type: "disable-module", scope: "PLATFORM" }]);
      expect(events.rows).toEqual([
        { event_type: "module.disabled", entity_type: "workspace_module", scope: "PLATFORM" },
        { event_type: "template_preset.enabled", entity_type: "workspace_template", scope: "PLATFORM" },
      ]);
      // Provisioning, the vehicle and the preset receipt exist and stay hidden.
      expect((all.rows[0] as { receipts: number }).receipts).toBe(4);
      expect((all.rows[0] as { events: number }).events).toBeGreaterThan(2);
    } finally {
      client.release();
    }
  });

  it("can write a module change and no other receipt or history row", async () => {
    const operator = await vendorOperator(ctx.db);
    const change = await dispatchCommand(platformDb(own.db), operator, {
      name: "enable-module",
      version: 2,
      envelope: { commandId: randomUUID(), idempotencyKey: `console-${randomUUID()}`, origin: "API" },
      payload: { workspaceSlug: company.slug, moduleCode: "MAINTENANCE" },
    });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    const receiptId = (change.body as { commandId: string }).commandId;

    const rewritten = await own.pool.query("update commands set result = '{}' where id = $1", [receiptId]);
    expect(rewritten.rowCount, "a finished receipt stays as it is").toBe(0);

    const receipt = (type: string, scope: string) =>
      own.pool.query(
        `insert into commands (id, workspace_id, command_type, scope, origin, status, initiated_by_principal_id, idempotency_key, payload)
         values ($1, $2, $3, $4, 'API', 'EXECUTED', $5, $6, '{}')`,
        [randomUUID(), company.id, type, scope, operator.principalId, randomUUID()],
      );
    await expect(receipt("set-template-preset", "PLATFORM")).rejects.toMatchObject({ code: REFUSED });
    await expect(receipt("provision-workspace", "PLATFORM")).rejects.toMatchObject({ code: REFUSED });
    await expect(receipt("record-expense", "WORKSPACE")).rejects.toMatchObject({ code: REFUSED });
    await expect(receipt("enable-module", "WORKSPACE")).rejects.toMatchObject({ code: REFUSED });

    const event = (type: string, entity: string, scope: string) =>
      own.pool.query(
        `insert into audit_events (workspace_id, command_id, event_type, actor_principal_id, scope, entity_type, entity_id)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [company.id, receiptId, type, operator.principalId, scope, entity, randomUUID()],
      );
    await expect(event("template_preset.enabled", "workspace_template", "PLATFORM")).rejects.toMatchObject({ code: REFUSED });
    await expect(event("module.renamed", "workspace_module", "PLATFORM")).rejects.toMatchObject({ code: REFUSED });
    await expect(event("module.enabled", "asset", "PLATFORM")).rejects.toMatchObject({ code: REFUSED });
    await expect(event("module.enabled", "workspace_module", "WORKSPACE")).rejects.toMatchObject({ code: REFUSED });
  });

  it("keeps the platform schema closed to the role that serves companies", async () => {
    for (const table of Object.keys(REACH).filter((name) => name.startsWith("platform."))) {
      const refused = await ctx.runtimeDb.execute(sql.raw(`select 1 from ${table}`)).then(
        () => undefined,
        (error: unknown) => sqlState(error),
      );
      expect(refused, table).toBe(REFUSED);
    }
  });
});
