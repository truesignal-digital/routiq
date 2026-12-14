import { randomUUID } from "node:crypto";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { renderSnapshot } from "../commands/contract-snapshots.js";
import { listCommandDefinitions } from "../commands/dispatcher.js";
import { currentPeriodCode } from "../commands/periods.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";
import { fuzzedPayload, type JsonSchema } from "./schema-arbitrary.js";

/**
 * Differential replay: offline clients resend commands (ARCHITECTURE.md §6), so
 * a run with retries must end exactly where a run without them ends.
 *
 * Two identical, separate databases get the same generated sequence of commands.
 * Database A receives each command once. Database B receives each command, often
 * an immediate retry of it (same envelope, keys in another order), and at the end
 * a late retry of every command that succeeded. Then:
 * - every first attempt answers the same in A and B (status and code);
 * - a retry of a success replays it (200, `idempotentReplay`, same record);
 * - a retry of a refusal is judged again and, with nothing changed, refused the same way;
 * - both databases hold the same rows in every table (receipts of refusals aside).
 *
 * The sequences are stateful: branches made earlier take expenses later, and
 * reversals and approvals point at earlier expenses, so ordering matters.
 */
const RUNS = Number(process.env["FUZZ_RUNS"] ?? 12);
const SEED = process.env["FUZZ_SEED"] === undefined ? undefined : Number(process.env["FUZZ_SEED"]);

type Request = { name: string; version: number; payload: Record<string, unknown> };
type Answer = { status: number; code: string | undefined; recordId: unknown; replay: unknown };

const BRANCH_CODES = ["DLA", "YDE", "GAR", "BFS"] as const;
const economicDate = `${currentPeriodCode(new Date(), "Africa/Douala")}-15`;

const createBranch = fc.record({ code: fc.constantFrom(...BRANCH_CODES), name: fc.constantFrom("Yaoundé", "Garoua", "Bafoussam", "Douala 2") }).map(
  ({ code, name }): Request => ({ name: "create-branch", version: 1, payload: { branchId: randomUUID(), code, name } }),
);

const recordExpense = fc
  .record({
    branchCode: fc.oneof({ weight: 3, arbitrary: fc.constant("DLA") }, { weight: 2, arbitrary: fc.constantFrom(...BRANCH_CODES, "NOPE") }),
    categoryCode: fc.oneof({ weight: 4, arbitrary: fc.constant("FUEL") }, { weight: 1, arbitrary: fc.constantFrom("TOLLS", "NO_SUCH_CATEGORY") }),
    lines: fc.array(fc.integer({ min: 1, max: 5_000_000 }), { minLength: 1, maxLength: 3 }),
    offBy: fc.oneof({ weight: 4, arbitrary: fc.constant(0) }, { weight: 1, arbitrary: fc.integer({ min: 1, max: 1000 }) }),
  })
  .map(({ branchCode, categoryCode, lines, offBy }): Request => ({
    name: "record-expense",
    version: 1,
    payload: {
      entryId: randomUUID(),
      branchCode,
      categoryCode,
      economicDate,
      amountMinor: lines.reduce((sum, line) => sum + line, 0) + offBy,
      paymentMethod: "CASH",
      postings: lines.map((line) => ({ amountMinor: line })),
    },
  }));

/** Commands that point at an earlier expense: index `pick` among the expenses generated so far. */
const pointer = fc.record({ kind: fc.constantFrom("reverse-entry", "approve-entry"), pick: fc.nat({ max: 20 }) });

const definitions = listCommandDefinitions().filter((def) => def.scope !== "platform");
const anyCommand = fc.constantFrom(...definitions).chain((def) =>
  fuzzedPayload(JSON.parse(renderSnapshot(def)) as JsonSchema).map((payload): Request => ({ name: def.name, version: def.version, payload: (payload ?? {}) as Record<string, unknown> })),
);

const step = fc.oneof(
  { weight: 2, arbitrary: createBranch },
  { weight: 4, arbitrary: recordExpense },
  { weight: 2, arbitrary: pointer },
  { weight: 2, arbitrary: anyCommand },
);

/** Turns pointers into real requests against the expenses before them. */
function resolve(steps: readonly (Request | { kind: string; pick: number })[]): Request[] {
  const expenses: string[] = [];
  const out: Request[] = [];
  for (const item of steps) {
    if ("name" in item) {
      if (item.name === "record-expense") expenses.push(String(item.payload["entryId"]));
      out.push(item);
      continue;
    }
    const target = expenses[item.pick % Math.max(expenses.length, 1)] ?? randomUUID();
    out.push(
      item.kind === "reverse-entry"
        ? { name: "reverse-entry", version: 1, payload: { reversalEntryId: randomUUID(), originalEntryId: target, reason: "Saisie en double" } }
        : { name: "approve-entry", version: 1, payload: { entryId: target } },
    );
  }
  return out;
}

const reversed = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).reverse());

describe("differential replay", () => {
  type Side = { ctx: Awaited<ReturnType<typeof createTestApp>>; token: string; state: () => Promise<Record<string, string[]>> };
  const sides: Side[] = [];

  /** Every client-generated id across all runs: equal on both sides, so kept; any other uuid is the server's and differs. */
  const clientIds = new Set<string>();
  const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const TIMESTAMP = /^\d{4,}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
  /** Every time a request carried, as epoch ms: equal on both sides, so kept; any other time is the server's clock. */
  const clientTimes = new Set<number>();
  /** Server-made ids, wall-clock times and salted hashes differ between the databases by design; everything else must match. */
  function normalize(value: unknown): unknown {
    if (typeof value === "string") {
      if (TIMESTAMP.test(value)) {
        const ms = Date.parse(value);
        return clientTimes.has(ms) ? new Date(ms).toISOString() : "<time>";
      }
      // A PIN hash is salted afresh on each side.
      if (value.startsWith("scrypt:")) return "<salted-hash>";
      // Ids also hide inside text, like a counter scope "ENTRY:<branch id>:2026".
      return value.replace(UUID_ANYWHERE, (id) => (clientIds.has(id.toLowerCase()) ? id.toLowerCase() : "<server-id>"));
    }
    if (Array.isArray(value)) return value.map(normalize);
    if (value !== null && typeof value === "object") {
      // Every column stays, time columns included: a time the client sent must match exactly, a server time only in being set.
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
    }
    return value;
  }

  /** Tables whose rows differ, each with a row only one side has: empty when the databases agree. */
  async function differences(a: Side, b: Side): Promise<string[]> {
    const [left, right] = [await a.state(), await b.state()];
    return Object.keys(left).flatMap((table) => {
      const l = left[table] ?? [];
      const r = right[table] ?? [];
      if (JSON.stringify(l) === JSON.stringify(r)) return [];
      const onlyLeft = l.find((row) => !r.includes(row));
      const onlyRight = r.find((row) => !l.includes(row));
      return [`${table}: ${l.length} rows without retries, ${r.length} with; only without: ${onlyLeft ?? "-"}; only with: ${onlyRight ?? "-"}`];
    });
  }

  async function side(): Promise<Side> {
    const ctx = await createTestApp({ isolated: true });
    const { workspace } = await seedWorkspace(ctx.db, "replay");
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    const { token } = await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id });
    const tables = ((await ctx.db.execute(sql`
      select quote_ident(table_schema) || '.' || quote_ident(table_name) as name from information_schema.tables
      where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema', 'drizzle')
        and not (table_schema = 'public' and table_name in ('commands', 'sessions'))
      order by 1
    `)).rows as { name: string }[]).map((row) => row.name);
    // Every row of every table, as JSON; of `commands` only the successes, since refusals leave a receipt per attempt.
    const dump = async () => {
      const out: Record<string, string[]> = {};
      for (const table of [...tables, "commands(EXECUTED)"]) {
        const query =
          table === "commands(EXECUTED)"
            ? "select to_jsonb(c) - 'id' - 'result' - 'duration_ms' as row from public.commands c where status = 'EXECUTED'"
            : `select to_jsonb(t) as row from ${table} t`;
        const rows = (await ctx.db.execute(sql.raw(query))).rows as { row: unknown }[];
        out[table] = rows.map((row) => JSON.stringify(normalize(row.row))).sort();
      }
      return out;
    };
    // Only what the commands changed is compared: the seeds differ (random names), the commands must not.
    const seeded = await dump();
    const state = async () => {
      const now = await dump();
      return Object.fromEntries(Object.entries(now).map(([table, rows]) => {
        const before = new Set(seeded[table] ?? []);
        const gone = (seeded[table] ?? []).filter((row) => !rows.includes(row)).map((row) => `- ${row}`);
        return [table, [...gone, ...rows.filter((row) => !before.has(row)).map((row) => `+ ${row}`)]];
      }));
    };
    return { ctx, token, state };
  }

  beforeAll(async () => {
    sides.push(await side(), await side());
  });

  afterAll(async () => {
    await Promise.all(sides.map((s) => s.ctx.close()));
  });

  /** When the device says the command happened: stored on the receipt, so a replay that rewrites it must show. */
  const occurred = fc
    .date({ min: new Date("2026-01-01T00:00:00Z"), max: new Date("2026-12-31T00:00:00Z"), noInvalidDate: true })
    .map((date) => date.toISOString());

  async function send(s: Side, request: Request, envelope: { commandId: string; idempotencyKey: string; clientOccurredAt: string }, payload = request.payload): Promise<Answer> {
    const response = await s.ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${request.name}`,
      headers: { authorization: `Bearer ${s.token}` },
      payload: { version: request.version, envelope: { ...envelope, origin: "OFFLINE_SYNC" }, payload },
    });
    expect(response.statusCode, `${request.name}: ${response.body.slice(0, 300)}`).toBeLessThan(500);
    const body = JSON.parse(response.body) as { error?: { code?: string }; recordId?: unknown; idempotentReplay?: unknown };
    return { status: response.statusCode, code: body.error?.code, recordId: body.recordId, replay: body.idempotentReplay };
  }

  it("ends in the same state with or without retries", async () => {
    let successes = 0;
    let refusals = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 3, maxLength: 14 }), fc.array(fc.boolean(), { minLength: 14, maxLength: 14 }), fc.array(occurred, { minLength: 14, maxLength: 14 }), async (steps, retryNow, occurredAt) => {
        const [a, b] = sides as [Side, Side];
        const requests = resolve(steps);
        const envelopes = requests.map((_, i) => ({ commandId: randomUUID(), idempotencyKey: randomUUID(), clientOccurredAt: occurredAt[i]! }));
        for (const found of JSON.stringify([requests, envelopes]).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []) clientIds.add(found.toLowerCase());
        for (const found of JSON.stringify([requests, envelopes]).match(/\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2})/g) ?? []) clientTimes.add(Date.parse(found));

        const firstA: Answer[] = [];
        for (const [i, request] of requests.entries()) firstA.push(await send(a, request, envelopes[i]!));
        for (const answer of firstA) answer.status === 200 ? successes++ : refusals++;

        const firstB: Answer[] = [];
        for (const [i, request] of requests.entries()) {
          const first = await send(b, request, envelopes[i]!);
          firstB.push(first);
          if (retryNow[i]) {
            const retry = await send(b, request, envelopes[i]!, reversed(request.payload));
            if (first.status === 200) expect(retry, `${request.name} retry`).toEqual({ ...first, replay: true });
            else expect({ status: retry.status, code: retry.code }, `${request.name} retry`).toEqual({ status: first.status, code: first.code });
          }
        }
        expect(firstB.map(({ status, code }) => [status, code]), "first attempts answer the same with and without retries").toEqual(
          firstA.map(({ status, code }) => [status, code]),
        );

        // Late retries of every success, after everything else has happened.
        for (const [i, request] of requests.entries()) {
          if (firstB[i]!.status !== 200) continue;
          const late = await send(b, request, envelopes[i]!, reversed(request.payload));
          expect(late, `${request.name} late retry`).toEqual({ ...firstB[i]!, replay: true });
        }

        expect(await differences(a, b), "retries changed the data").toEqual([]);
      }),
      { numRuns: RUNS, ...(SEED === undefined ? {} : { seed: SEED }) },
    );
    // The sequences must exercise both paths, or the comparison proves little.
    expect(successes, "commands that succeeded").toBeGreaterThan(RUNS);
    expect(refusals, "commands that were refused").toBeGreaterThan(RUNS);

    // The comparison itself must see a change in any column, not only counts.
    const [a, b] = sides as [Side, Side];
    expect(await differences(a, b)).toEqual([]);
    await b.ctx.db.execute(sql`update branches set timezone = 'Africa/Lagos' where code = 'DLA'`);
    expect(await differences(a, b), "a changed branch time zone goes unnoticed").not.toEqual([]);
    await b.ctx.db.execute(sql`update branches set timezone = 'Africa/Douala' where code = 'DLA'`);
    expect(await differences(a, b)).toEqual([]);
    // A replay that rewrote when the command happened must show too (review round 2, N3).
    await b.ctx.db.execute(
      sql`update commands set client_occurred_at = client_occurred_at + interval '1 second' where id = (select id from commands where status = 'EXECUTED' and client_occurred_at is not null limit 1)`,
    );
    expect(await differences(a, b), "a rewritten client_occurred_at goes unnoticed").not.toEqual([]);
  }, Math.max(60_000, RUNS * 5_000));
});
