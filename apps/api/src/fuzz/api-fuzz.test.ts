import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTH_ERROR_CODES, COMMAND_ERROR_CODES, COMMAND_ORIGINS, READ_ERROR_CODES, TOGGLEABLE_MODULE_CODES, VALIDATION_ERROR_CODES } from "@routiq/contracts";
import { createSession } from "../auth/local.js";
import { renderSnapshot } from "../commands/contract-snapshots.js";
import { listCommandDefinitions } from "../commands/dispatcher.js";
import { listReadGates } from "../reads/define-read.js";
import type { ObjectStorage } from "../storage/types.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { EDGE_DATES, EDGE_TIMES, fuzzedPayload, hostile, hostileLeaf, type JsonSchema, type Known } from "./schema-arbitrary.js";

/**
 * Fuzzing the HTTP surface: every command and every read, fed generated and
 * hostile input. Whatever arrives, the API must
 * - never answer 5xx (a 500 is a crash the client cannot act on),
 * - answer a refusal with a stable error code from `@routiq/contracts`, never prose,
 * - write nothing on a refusal but the failure receipt in `commands`.
 *
 * The workspace has every module on, a vehicle, a second member and its
 * categories, and generated ids are drawn from those half the time, so requests
 * get past "not found" into handlers. Runs per property default to a CI-sized
 * number; `pnpm --filter @routiq/api fuzz` (1000 per property) digs deeper. A
 * failure prints the seed and the smallest request that still fails; replay it
 * with `FUZZ_SEED=<seed>` (ids are fresh each run, so it replays the shape).
 */
const RUNS = Number(process.env["FUZZ_RUNS"] ?? 30);
const SEED = process.env["FUZZ_SEED"] === undefined ? undefined : Number(process.env["FUZZ_SEED"]);
const options = (numRuns: number) => ({ numRuns, ...(SEED === undefined ? {} : { seed: SEED }) });
/** Per-test time budget, scaled with the number of runs (each request is a few milliseconds). */
const budget = (requests: number) => Math.max(30_000, requests * 60);

const KNOWN_CODES = new Set<string>([...AUTH_ERROR_CODES, ...VALIDATION_ERROR_CODES, ...COMMAND_ERROR_CODES]);
const READ_CODES = new Set<string>([...KNOWN_CODES, ...READ_ERROR_CODES, "REFERENCE_NOT_FOUND", "ROLE_FORBIDDEN", "MODULE_DISABLED"]);

const definitions = listCommandDefinitions();
const schemas = new Map(definitions.map((def) => [`${def.name}.v${def.version}`, JSON.parse(renderSnapshot(def)) as JsonSchema]));

/** Storage that holds objects in memory, so the artifact reads register and can be fuzzed without S3. */
function memoryStorage(): ObjectStorage {
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    presignPut: async (key) => `https://storage.invalid/put/${encodeURIComponent(key)}`,
    presignGet: async (key) => `https://storage.invalid/get/${encodeURIComponent(key)}`,
    getObject: async (key) => objects.get(key) ?? null,
    putObject: async (key, body, contentType) => void objects.set(key, { body, contentType }),
  };
}

/** Query names the reads use, and values at the edges of what they parse. */
const QUERY_NAMES = [
  "cursor", "limit", "from", "to", "date", "day", "week", "month", "periodCode", "postingPeriodCode", "status", "kind", "type",
  "q", "search", "branchId", "branchCode", "assetId", "activityId", "entryId", "issueId", "documentId", "workOrderId",
  "entityId", "entityType", "eventId", "category", "attention", "availability", "direction", "role", "lang", "since", "until",
  "sort", "includeDeactivated", "economicDateFrom", "economicDateTo", "costOutcome", "paymentMethod", "source", "readingType",
] as const;

/** Every field a list may be sorted by (`sort=<field>:asc|desc`); a cursor carries the same field back. */
const SORT_FIELDS = [
  "assetCode", "code", "displayName", "startedAt", "activityNumber", "economicDate", "postedAt", "amount", "entryNumber",
  "submittedAt", "observedAt", "occurredAt", "reportedAt", "createdAt",
] as const;

/**
 * A list position as the server mints it (base64url JSON of field, direction, boundary and id), but holding a
 * boundary it never would: a year-0000 or offset time, a NUL, a lone surrogate, a number where text belongs.
 * Sent with its sort half the time, so it also meets the default ordering (review round 2, N4).
 */
const cursorPair = fc
  .record({
    field: fc.constantFrom(...SORT_FIELDS),
    direction: fc.constantFrom("asc", "desc"),
    value: fc.oneof(
      fc.constantFrom(...EDGE_TIMES, ...EDGE_DATES, "a\u0000b", "\ud800", "", "9".repeat(30), "-9223372036854775809"),
      fc.string({ maxLength: 12 }),
      fc.integer(),
      fc.double(),
      fc.constant(null),
    ),
    id: fc.uuid({ version: 4 }),
    withSort: fc.boolean(),
  })
  .map(({ withSort, ...cursor }): [string, string][] => [
    ...(withSort ? [["sort", `${cursor.field}:${cursor.direction}`] as [string, string]] : []),
    ["cursor", Buffer.from(JSON.stringify(cursor)).toString("base64url")],
  ]);

describe("API fuzz", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let token: string;
  let known: Known;
  let ids: readonly string[];
  let rowCounts: () => Promise<string>;

  beforeAll(async () => {
    // Its own database, so row counts move only with this file's requests.
    ctx = await createTestApp({ isolated: true, storage: memoryStorage() });
    const { workspace, branch } = await seedWorkspace(ctx.db);
    for (const module of TOGGLEABLE_MODULE_CODES) await setModule(ctx.db, workspace.id, module, true);
    const director = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR", allBranches: true });
    const driver = await seedMember(ctx.db, { workspaceId: workspace.id, role: "DRIVER", allBranches: true });
    ({ token } = await createSession(ctx.db, { principalId: director.principal.id, workspaceId: workspace.id }));
    const assetId = await seedAsset(ctx.app, token);
    const categories = (await ctx.db.execute(sql`select id, code from categories where workspace_id = ${workspace.id}`)).rows as { id: string; code: string }[];
    // Records the commands that act on earlier ones need (close, reopen, legs, substitutes, approvals): without
    // a running trip, a planned trip, an issue, a work order, a person and an expense, those commands only ever
    // met REFERENCE_NOT_FOUND (review round 5, N11 and N12).
    const seed = async (name: string, payload: Record<string, unknown>) => {
      const response = await ctx.app.inject({
        method: "POST",
        url: `/v1/commands/${name}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { version: 1, envelope: { commandId: randomUUID(), idempotencyKey: randomUUID(), origin: "HUMAN_UI" }, payload },
      });
      expect(response.statusCode, `seeding ${name}: ${response.body.slice(0, 300)}`).toBe(200);
      return String(Object.values(payload)[0]);
    };
    const personId = await seed("register-person", { personId: randomUUID(), displayName: "Fuzz Driver", branchCode: "DLA", defaultRole: "DRIVER" });
    const trips: string[] = [];
    for (const day of ["2026-12-01", "2026-12-02"]) {
      const tripAsset = await seedAsset(ctx.app, token);
      trips.push(
        await seed("create-activity", {
          activityId: randomUUID(), branchCode: "DLA", activityTypeCode: "HAULAGE_JOB", templateCode: "TRUCKING",
          primarySegmentId: randomUUID(), primaryAssetId: tripAsset, startedAt: `${day}T08:00:00.000Z`,
        }),
        tripAsset,
      );
    }
    // A place already in use: a later place reference drawing this id under another name must still resolve (N13).
    const placeId = randomUUID();
    await seed("record-movement-leg", {
      legId: randomUUID(), activityId: trips[0], legNo: 1,
      origin: { kind: "place", placeId, name: "Douala Port" }, destination: { kind: "text", text: "Edea" },
    });
    const plannedTrip = await seed("plan-trip", {
      activityId: randomUUID(), branchCode: "DLA", activityTypeCode: "HAULAGE_JOB", templateCode: "TRUCKING",
      plannedStartAt: "2027-01-05T08:00:00+01:00", plannedAssetId: assetId, plannedDriverPersonId: personId,
    });
    const issueId = await seed("report-issue", { issueId: randomUUID(), assetId, description: "brakes", safetyCritical: false });
    const workOrderId = await seed("create-work-order", { workOrderId: randomUUID(), assetId, description: "brake pads", expectedCostMinor: 50_000 });
    const expenseId = await seed("record-expense", {
      entryId: randomUUID(), branchCode: "DLA", categoryCode: "FUEL", economicDate: "2026-12-01", amountMinor: 25_000, paymentMethod: "CASH", postings: [{ amountMinor: 25_000 }],
    });
    ids = [
      assetId, branch.id, director.principal.id, driver.principal.id, ...categories.slice(0, 6).map((row) => row.id),
      personId, ...trips, plannedTrip, issueId, workOrderId, expenseId, placeId,
    ];
    known = { ids, codes: ["DLA", ...categories.map((row) => row.code)] };

    // Every table a command could write, except `commands`, where a refusal leaves its receipt by design.
    const tables = (await ctx.db.execute(sql`
      select quote_ident(table_schema) || '.' || quote_ident(table_name) as name from information_schema.tables
      where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema', 'drizzle')
        and not (table_schema = 'public' and table_name in ('commands', 'sessions'))
      order by 1
    `)).rows as { name: string }[];
    const countAll = tables.map((table) => `select '${table.name}' as t, count(*) as n from ${table.name}`).join(" union all ");
    rowCounts = async () => JSON.stringify((await ctx.db.execute(sql.raw(countAll))).rows);
  }, 120_000);

  afterAll(async () => {
    await ctx?.close();
  });

  const post = (url: string, body: unknown) =>
    ctx.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, payload: JSON.stringify(body) });

  /** What each command version answered, for the depth check at the end. */
  const answers = new Map<string, Set<string>>();
  const tally = (label: string, response: { statusCode: number; body: string }) => {
    const code = response.statusCode === 200 ? "200" : String((JSON.parse(response.body) as { error?: { code?: string } }).error?.code);
    answers.set(label, (answers.get(label) ?? new Set()).add(code));
  };

  /** The three promises above, for one response. */
  async function holds(response: { statusCode: number; body: string }, before: string, codes: ReadonlySet<string>, what: string) {
    expect(response.statusCode, `${what} answered ${response.statusCode}: ${response.body.slice(0, 500)}`).toBeLessThan(500);
    if (response.statusCode >= 400) {
      let code: unknown;
      try {
        code = (JSON.parse(response.body) as { error?: { code?: unknown } }).error?.code;
      } catch {
        code = undefined;
      }
      expect(typeof code === "string" && codes.has(code), `${what} refused with ${String(code)}, not a code from @routiq/contracts: ${response.body.slice(0, 300)}`).toBe(true);
      expect(await rowCounts(), `${what} was refused but wrote rows`).toBe(before);
    }
  }

  /** A valid envelope, its optional fields included, at times with edge dates. */
  const envelope = fc.record(
    {
      commandId: fc.uuid({ version: 4 }),
      idempotencyKey: fc.uuid({ version: 4 }),
      origin: fc.constantFrom(...COMMAND_ORIGINS),
      clientOccurredAt: fc.oneof(
        fc.date({ noInvalidDate: true, min: new Date("2000-01-01"), max: new Date("2099-01-01") }).map((date) => date.toISOString()),
        fc.constantFrom(...EDGE_DATES).map((day) => `${day}T00:00:00.000Z`),
        fc.constantFrom(...EDGE_TIMES),
      ),
      // Small versions meet real rows; the int4 edge and past it meet a Postgres integer column (review round 3, N6).
      expectedVersion: fc.oneof(
        { weight: 4, arbitrary: fc.integer({ min: 0, max: 5 }) },
        { weight: 1, arbitrary: fc.constantFrom(2_147_483_647, 2_147_483_648, Number.MAX_SAFE_INTEGER) },
      ),
    },
    { requiredKeys: ["commandId", "idempotencyKey", "origin"] },
  );

  it("survives arbitrary JSON sent to any command", async () => {
    const names = [...new Set(definitions.map((def) => def.name)), "no-such-command"];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...names), fc.oneof(fc.jsonValue(), fc.record({ version: hostileLeaf, envelope: hostileLeaf, payload: fc.jsonValue() })), async (name, body) => {
        const before = await rowCounts();
        await holds(await post(`/v1/commands/${name}`, body), before, KNOWN_CODES, `POST /v1/commands/${name}`);
      }),
      options(RUNS * 4),
    );
  }, budget(RUNS * 4));

  it("survives hostile envelopes around a generated payload", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...definitions).chain((def) => fc.tuple(fc.constant(def), fuzzedPayload(schemas.get(`${def.name}.v${def.version}`) ?? {}, known), envelope.chain(hostile))),
        async ([def, payload, env]) => {
          const before = await rowCounts();
          await holds(await post(`/v1/commands/${def.name}`, { version: def.version, envelope: env, payload }), before, KNOWN_CODES, `${def.name}.v${def.version}`);
        },
      ),
      options(RUNS * 2),
    );
  }, budget(RUNS * 2));

  // One property per command version, so a failure names the command and each gets its share of runs.
  it.each(definitions.map((def) => [`${def.name}.v${def.version}`, def] as const))(
    "%s survives generated and hostile payloads",
    async (label, def) => {
      const schema = schemas.get(label) ?? {};
      await fc.assert(
        fc.asyncProperty(fuzzedPayload(schema, known), envelope, async (payload, env) => {
          const before = await rowCounts();
          const response = await post(`/v1/commands/${def.name}`, { version: def.version, envelope: env, payload });
          await holds(response, before, KNOWN_CODES, label);
          tally(label, response);
        }),
        options(RUNS),
      );
    },
    budget(RUNS),
  );

  it("survives hostile path parameters and query strings on every read", async () => {
    const reads = [...listReadGates().keys()];
    expect(reads.filter((path) => path.includes("artifact")).length, "artifact reads are registered").toBeGreaterThan(0);
    // Path segments go in as written: a known id, a real-looking one, or raw text and malformed percent-encoding.
    const segment = fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom(...ids) },
      { weight: 1, arbitrary: fc.uuid({ version: 4 }) },
      { weight: 1, arbitrary: fc.constantFrom("00000000-0000-0000-0000-000000000000", "x", "%00", "..", "%E0%A4%A", "%ZZ", "%FF", "%ud800", "1e400", "-1", "0000-01") },
      { weight: 1, arbitrary: fc.string({ minLength: 1, maxLength: 30 }).map(encodeURIComponent) },
    );
    const value = fc.oneof(
      fc.string({ maxLength: 40 }),
      fc.integer().map(String),
      fc.constantFrom(...ids),
      fc.constantFrom(...EDGE_DATES, "0000-01", "0001-01", "9999-12", "2026-02-30", "", "-1", "0", "999999999999", "null", "[]", "x".repeat(5000)),
    );
    const pair = fc.tuple(fc.oneof({ weight: 4, arbitrary: fc.constantFrom(...QUERY_NAMES) }, { weight: 1, arbitrary: fc.string({ minLength: 1, maxLength: 10 }) }), value);
    const sortValue = fc.tuple(fc.constantFrom(...SORT_FIELDS), fc.constantFrom("asc", "desc")).map(([field, dir]): [string, string] => ["sort", `${field}:${dir}`]);
    const query = fc
      .tuple(fc.array(fc.oneof({ weight: 4, arbitrary: pair }, { weight: 1, arbitrary: sortValue }), { maxLength: 4 }), fc.option(cursorPair, { freq: 3 }))
      .map(([pairs, cursor]) => [...pairs, ...(cursor ?? [])]);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...reads), fc.array(segment, { minLength: 4, maxLength: 4 }), query, fc.boolean(), async (path, params, pairs, rawQuery) => {
        let next = 0;
        const filled = path.replace(/:[A-Za-z]+/g, () => params[next++ % params.length] ?? "x");
        const search = rawQuery ? pairs.map(([key, val]) => `${key}=${val}`).join("&") : new URLSearchParams(pairs).toString();
        const url = `${filled}?${search}`;
        const before = await rowCounts();
        const response = await ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        await holds(response, before, READ_CODES, `GET ${url.slice(0, 200)}`);
      }),
      options(RUNS * 15),
    );
  }, budget(RUNS * 15));

  it("reads every read plainly over the state the command properties left", async () => {
    // Hostile queries are mostly refused before they meet stored data; a plain read is not. Edge values the
    // commands stored (a year-999 issue, a maximum amount) break reads only here, on every run (review round 4).
    for (const path of listReadGates().keys()) {
      for (const id of path.includes(":") ? ids : [""]) {
        const url = path.replace(/:[A-Za-z]+/g, id);
        const before = await rowCounts();
        const response = await ctx.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
        await holds(response, before, READ_CODES, `GET ${url}`);
      }
    }
  }, budget(2000));

  it("generates payloads that reach past validation for most commands", () => {
    // Without this the fuzzer could drift into only testing the schema check.
    const reaching = definitions.filter((def) => {
      const sample = fc.sample(fuzzedPayload(schemas.get(`${def.name}.v${def.version}`) ?? {}, known), { numRuns: 30, seed: 7 });
      return sample.some((payload) => def.payloadSchema.safeParse(payload).success);
    });
    const missed = definitions.filter((def) => !reaching.includes(def)).map((def) => `${def.name}.v${def.version}`);
    expect(reaching.length / definitions.length, `payloads never valid for: ${missed.join(", ")}`).toBeGreaterThanOrEqual(0.9);
  });

  it("reaches handlers over HTTP, not only the gates in front of them", () => {
    // A version whose every answer is a gate refusal was never fuzzed past its gates.
    const GATES = new Set(["VALIDATION_FAILED", "COMMAND_SCOPE_FORBIDDEN", "MODULE_DISABLED", "ROLE_FORBIDDEN", "AUTH_REQUIRED"]);
    const stuck = [...answers].filter(([, codes]) => [...codes].every((code) => GATES.has(code))).map(([label, codes]) => `${label} (${[...codes].join(", ")})`);
    if (process.env["FUZZ_REPORT"]) writeFileSync(process.env["FUZZ_REPORT"], [...answers].map(([label, codes]) => `${label}: ${[...codes].join(" ")}`).join("\n"));
    expect(answers.size).toBe(definitions.length);
    expect(stuck.length / definitions.length, `only gate refusals for: ${stuck.join("; ")}`).toBeLessThanOrEqual(0.2);
  });
});
