import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTH_ERROR_CODES, COMMAND_ERROR_CODES, COMMAND_ORIGINS, VALIDATION_ERROR_CODES } from "@routiq/contracts";
import { createSession } from "../auth/local.js";
import { renderSnapshot } from "../commands/contract-snapshots.js";
import { listCommandDefinitions } from "../commands/dispatcher.js";
import { listReadGates } from "../reads/define-read.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";
import { fuzzedPayload, hostile, hostileLeaf, type JsonSchema } from "./schema-arbitrary.js";

/**
 * Fuzzing the HTTP surface: every command and every read, fed generated and
 * hostile input. Whatever arrives, the API must
 * - never answer 5xx (a 500 is a crash the client cannot act on),
 * - answer a refusal with a stable error code from `@routiq/contracts`, never prose,
 * - write nothing on a refusal but the failure receipt in `commands`.
 *
 * Runs per property default to a CI-sized number; `pnpm --filter
 * @routiq/api fuzz` (1000 per property) digs deeper. A failure prints the seed and the smallest
 * request that still fails: replay it with `FUZZ_SEED=<seed>`.
 */
const RUNS = Number(process.env["FUZZ_RUNS"] ?? 30);
const SEED = process.env["FUZZ_SEED"] === undefined ? undefined : Number(process.env["FUZZ_SEED"]);
const options = (numRuns: number) => ({ numRuns, ...(SEED === undefined ? {} : { seed: SEED }) });

const KNOWN_CODES = new Set<string>([...AUTH_ERROR_CODES, ...VALIDATION_ERROR_CODES, ...COMMAND_ERROR_CODES]);
const READ_CODES = new Set<string>([...KNOWN_CODES, "REFERENCE_NOT_FOUND", "ROLE_FORBIDDEN", "MODULE_DISABLED"]);

const definitions = listCommandDefinitions();
const schemas = new Map(definitions.map((def) => [`${def.name}.v${def.version}`, JSON.parse(renderSnapshot(def)) as JsonSchema]));

describe("API fuzz", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let token: string;
  let rowCounts: () => Promise<string>;

  beforeAll(async () => {
    // Its own database, so row counts move only with this file's requests.
    ctx = await createTestApp({ isolated: true });
    const { workspace } = await seedWorkspace(ctx.db);
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    ({ token } = await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id }));

    // Every table a command could write, except `commands`, where a refusal leaves its receipt by design.
    const tables = (await ctx.db.execute(sql`
      select quote_ident(table_schema) || '.' || quote_ident(table_name) as name from information_schema.tables
      where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema', 'drizzle')
        and not (table_schema = 'public' and table_name in ('commands', 'sessions'))
      order by 1
    `)).rows as { name: string }[];
    const countAll = tables.map((table) => `select '${table.name}' as t, count(*) as n from ${table.name}`).join(" union all ");
    rowCounts = async () => JSON.stringify((await ctx.db.execute(sql.raw(countAll))).rows);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const post = (url: string, body: unknown) =>
    ctx.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, payload: JSON.stringify(body) });

  /** The three promises above, for one response. */
  async function holds(response: { statusCode: number; body: string }, before: string, codes: ReadonlySet<string>, what: string) {
    expect(response.statusCode, `${what} answered ${response.statusCode}: ${response.body.slice(0, 500)}`).toBeLessThan(500);
    if (response.statusCode >= 400) {
      const code = (JSON.parse(response.body) as { error?: { code?: unknown } }).error?.code;
      expect(typeof code === "string" && codes.has(code), `${what} refused with ${String(code)}, not a code from @routiq/contracts: ${response.body.slice(0, 300)}`).toBe(true);
      expect(await rowCounts(), `${what} was refused but wrote rows`).toBe(before);
    }
  }

  const envelope = fc.record({
    commandId: fc.uuid({ version: 4 }),
    idempotencyKey: fc.uuid({ version: 4 }),
    origin: fc.constantFrom(...COMMAND_ORIGINS),
  });

  it("survives arbitrary JSON sent to any command", async () => {
    const names = [...new Set(definitions.map((def) => def.name)), "no-such-command"];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...names), fc.oneof(fc.jsonValue(), fc.record({ version: hostileLeaf, envelope: hostileLeaf, payload: fc.jsonValue() })), async (name, body) => {
        const before = await rowCounts();
        await holds(await post(`/v1/commands/${name}`, body), before, KNOWN_CODES, `POST /v1/commands/${name}`);
      }),
      options(RUNS * 4),
    );
  });

  it("survives hostile envelopes around a generated payload", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...definitions).chain((def) => fc.tuple(fc.constant(def), fuzzedPayload(schemas.get(`${def.name}.v${def.version}`) ?? {}), envelope.chain(hostile))),
        async ([def, payload, env]) => {
          const before = await rowCounts();
          await holds(await post(`/v1/commands/${def.name}`, { version: def.version, envelope: env, payload }), before, KNOWN_CODES, `${def.name}.v${def.version}`);
        },
      ),
      options(RUNS * 2),
    );
  });

  // One property per command version, so a failure names the command and each gets its share of runs.
  it.each(definitions.map((def) => [`${def.name}.v${def.version}`, def] as const))("%s survives generated and hostile payloads", async (label, def) => {
    const schema = schemas.get(label) ?? {};
    await fc.assert(
      fc.asyncProperty(fuzzedPayload(schema), envelope, async (payload, env) => {
        const before = await rowCounts();
        await holds(await post(`/v1/commands/${def.name}`, { version: def.version, envelope: env, payload }), before, KNOWN_CODES, label);
      }),
      options(RUNS),
    );
  });

  it("survives hostile path parameters and query strings on every read", async () => {
    const reads = [...listReadGates().keys()];
    expect(reads.length).toBeGreaterThan(10);
    const segment = fc.oneof(fc.uuid({ version: 4 }), fc.constantFrom("00000000-0000-0000-0000-000000000000", "x", "%00", "..", "%E0%A4%A", "1e400", "-1"), fc.string({ minLength: 1, maxLength: 30 }));
    const query = fc.dictionary(
      fc.oneof(fc.constantFrom("cursor", "limit", "branchCode", "from", "to", "date", "status", "q", "assetId", "period", "sort", "lang"), fc.string({ minLength: 1, maxLength: 10 })),
      fc.oneof(fc.string({ maxLength: 40 }), fc.integer().map(String), fc.constantFrom("", "-1", "0", "999999999999", "2026-02-30", "null", "[]", "%ZZ", "x".repeat(5000))),
      { maxKeys: 4 },
    );
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...reads), fc.array(segment, { minLength: 4, maxLength: 4 }), query, async (path, params, search) => {
        let next = 0;
        const filled = path.replace(/:[A-Za-z]+/g, () => encodeURIComponent(params[next++ % params.length] ?? "x"));
        const url = `${filled}?${new URLSearchParams(search).toString()}`;
        const before = await rowCounts();
        const response = await ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        await holds(response, before, READ_CODES, `GET ${url}`);
      }),
      options(RUNS * 6),
    );
  });

  it("generates payloads that reach past validation for most commands", () => {
    // Without this the fuzzer could drift into only testing the schema check.
    const reaching = definitions.filter((def) => {
      const sample = fc.sample(fuzzedPayload(schemas.get(`${def.name}.v${def.version}`) ?? {}), { numRuns: 30, seed: 7 });
      return sample.some((payload) => def.payloadSchema.safeParse(payload).success);
    });
    const missed = definitions.filter((def) => !reaching.includes(def)).map((def) => `${def.name}.v${def.version}`);
    expect(reaching.length / definitions.length, `payloads never valid for: ${missed.join(", ")}`).toBeGreaterThanOrEqual(0.9);
  });
});
