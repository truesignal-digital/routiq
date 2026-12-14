# Property-based and mutation testing

Example tests check the inputs someone thought of. Two techniques check the rest, and both run in CI.

## Property-based tests (fast-check)

A property test states a rule that must hold for every input, and [fast-check](https://fast-check.dev) generates hundreds of inputs trying to break it. On a failure it prints the seed and the smallest input that still fails, so the failure reproduces.

Name them `*.property.test.ts`. Where they live today:

| File | Rule it holds |
|---|---|
| `apps/api/src/commands/canonical-json.test.ts` | A payload has one canonical text whatever its key order; different payloads never share one; stored fingerprints keep their key order (golden) |
| `apps/api/src/commands/postings-and-replay.property.test.ts` | Model-based, over HTTP and Postgres: an expense commits iff its lines sum to its amount, and the database agrees; an exact retry in any key order replays; the same key with another payload is 409 and writes nothing |
| `packages/contracts/src/client-scope.property.test.ts` | A workspace, tenant or actor key is found at any depth and in any spelling; ordinary keys and text values are never refused |
| `packages/domain/src/money.property.test.ts` | XAF accepts exactly the safe integers, and the formatted digits are the amount's digits (never divided by 100) |
| `packages/domain/src/stock-valuation.property.test.ts` | Rounding is to the nearest, ties to even; draining a bucket in any steps issues exactly its value and lands on 0/0; partial returns never exceed the issue's cost and a full return reconstructs it; the bucket always equals the sum of its movements (#29) |

The first property above found a real bug: `localeCompare` calls some different keys equal (`""` and `"\u0000"`, `"a"` and `"a​"`, `"é"` and `"é"`), so the order those keys arrived in leaked into the idempotency fingerprint. Ties now break by code unit; every other key keeps the order stored fingerprints were made with.

Write a property when a rule is "for every …": sums, round trips, order independence, idempotency, a model the system must agree with. Keep examples for specific cases a reader should see.

## Mutation testing (Stryker)

`pnpm mutation` plants small bugs (a flipped `<`, a removed `^` anchor, an emptied string) in the files each package's `stryker.config.json` lists under `mutate`, and runs the tests against each one. A mutant the tests miss "survives". The score is the share killed.

| Package | Mutated | Score when added |
|---|---|---|
| `packages/domain` | `money.ts`, `evidence.ts`, `stock-valuation.ts` | 89.1% before this work, 100% after; `stock-valuation.ts` 100% from its first commit |
| `packages/contracts` | `client-scope.ts`, `envelope.ts`, `errors.ts` | 80.8% before, 89.5% after |
| `apps/api` | `commands/canonical-json.ts` (pure tests only, `vitest.mutation.config.ts`) | 90.3% (the 3 survivors are equivalent mutants) |

Each config's `thresholds.break` is the floor: CI fails when the score drops below it. Raise it when you kill more mutants; lower it only with a reason in the PR. Mutation runs seed fast-check (`mutation.setup.ts`) so a score does not wobble between runs; `pnpm test` keeps random seeds so CI keeps exploring new inputs.

To read what survived: `reports/mutation/mutation.json` after a run, or the clear-text report it prints. A surviving mutant is either a missing test or code that does nothing (delete it).

Add a file to `mutate` when it holds a rule that matters and its tests run without Postgres. Files whose tests need the database stay out until the run is fast enough.

## Fuzzing the API (fast-check over HTTP)

`apps/api/src/fuzz/` throws generated and hostile requests at the running API, through Fastify and a real Postgres, and holds three promises for every one of them:

- it never answers 5xx;
- a refusal carries a stable code from `@routiq/contracts`, never prose;
- a refusal writes nothing but its failure receipt in `commands`.

| File | What it sends |
|---|---|
| `api-fuzz.test.ts` | Into a workspace with every module on, a vehicle, two members and the preset categories: arbitrary JSON to every command; hostile envelopes (with `clientOccurredAt` and `expectedVersion`); for every command version, payloads built from its JSON Schema (`schema-arbitrary.ts`, the same schema `contract-snapshots/` stores), with ids and `...Code` fields drawn half the time from what the database holds, and one hostile edit (a dropped key, a wrong type, an edge number, a NUL or lone surrogate, a year-0000 or 9999 date, a timestamp whose offset carries it past year 1 or 9999, 30 to 3000 levels of nesting, a `__proto__` key); hostile path segments (malformed percent-encoding included), query strings, `sort` values and forged list cursors (a year-0000 or offset time, a NUL, a lone surrogate, a number where text belongs) to every read `defineRead` registered, the artifact reads included (an in-memory storage stub). After the command properties, every read is also read plainly (known ids, no query) over the state they left, since hostile queries are mostly refused before they meet stored data. Two more checks keep it honest: the generator reaches past validation for at least 90% of versions, and at most 20% of versions only ever meet gate refusals over HTTP. |
| `differential-replay.test.ts` | The same stateful sequence of commands (branches, expenses, reversals and approvals of earlier expenses, and random commands) to two separate databases, once without retries and once with immediate and late retries in another key order. Every first attempt must answer the same, every retry of a success must replay it, every retry of a refusal must be refused the same way, and every row each database gained must match, time columns included: a time the request carried must be equal on both sides, and only server-made ids, server clock times and salted hashes are set aside. The test then changes a branch's time zone, and separately one receipt's `client_occurred_at`, on one side and checks the comparison notices each. Planting either "receipts never found" or "every replay rewrites the branches" fails it. |
| `found-by-fuzzing.test.ts` | Each failure the fuzzer or its review found, kept as a plain example. |

A new command or read is fuzzed the day it is registered; nothing to add.

CI runs a small number of cases per property inside `pnpm test` (about a minute). To dig deeper: `pnpm --filter @routiq/api fuzz` (1000 cases per property), or set `FUZZ_RUNS=N`; test time limits scale with it. A failure prints the seed and the smallest failing request; `FUZZ_SEED=<seed>` replays its shape (ids are fresh each run, and the database keeps what earlier runs wrote). `FUZZ_REPORT=<file>` writes what each command version answered.

What it found, all fixed with an example in `found-by-fuzzing.test.ts`. The HTTP edge (`apps/api/src/edge.ts`) now refuses, for every route, input Postgres cannot store: a U+0000 or a lone UTF-16 surrogate in any string or key, and nesting deeper than 32 levels. Before, each crashed commands with a 500.

- A time outside the years Postgres stores (year 0000 is valid ISO 8601 and accepted by Zod; an offset carries `0001-01-01T00:00:00+00:01` into year 0 and `9999-12-31T23:59:59-05:00` into 10000) answered 500. The edge cannot tell such a date from text that looks like one (`0000-01` is a fine asset code), so Postgres refuses it and `inputDataException` (`edge.ts`) turns its data exceptions 22007, 22008, 22009, 22P05 and 22021 into `400 VALIDATION_FAILED` in the command pipeline and in every read's failure path (`sendReadFailure`). Reads log these at warn level, since a date the server computed out of range would land there too (#800).
- A forged list cursor holding a year-0000 time or a NUL reached Postgres; `cursor.ts` now refuses boundaries the server never mints.

- Fastify's own errors (an unparseable body, a `__proto__` key, a malformed URL, an unknown route) answered in English with no code; they now answer `VALIDATION_FAILED`, `REFERENCE_NOT_FOUND` and the like.
- Year arithmetic dropped leading zeros (`lock-period` wrote `23-12-01`; `addDays` read years 0–99 as 1900–1999 and wrote 10000 as `+010000`; `monthBounds` and `shiftMonth` the same): reads over `to=9999-12-31` crashed, and a vehicle's finance for `0023-01` charted months no period matches. Years are now padded to four digits.
- `record-meter-reading` on an unknown vehicle hit the foreign key and answered 500; it now answers `REFERENCE_NOT_FOUND`.

- An `expectedVersion` past what Postgres `integer` holds (2147483648) answered 500 on commands that compare `row_version`; the dispatcher now refuses it with `VALIDATION_FAILED`, and the fuzzer's envelopes draw versions at that edge.
- An expense dated in year 1 broke `/v1/todo`: the open month 0001-01 "ended" on `1-02-01` (#800). Years are padded there too.
- An issue reported in year 999, or late on 9999-12-31 (already year 10000 in Douala), broke `/v1/todo`: `currentBusinessDate` wrote Intl's `999-06-01` and `10000-01-01`, which `Date.parse` reads as NaN. `isoYear` (`reads/business-date.ts`) now writes four digits, or the expanded `+010000` past 9999, there and in `currentPeriodCode`.
- `close-activity` with an end at or before the trip's start stamped the open segment past its interval check (500); it now answers `422 VALIDATION_FAILED`, as `sheet-writer` does.
- `record-movement-leg` with `distanceKm`, `passengerCount` or `legNo` past a Postgres `integer` failed as 22003 (500). Commands (not reads) now map 22003 to `400 VALIDATION_FAILED` too. The fuzzer seeds a person, two running trips, a planned trip, an issue, a work order and an expense into its known ids, so commands acting on earlier records reach their handlers.
- A place reference whose client id was already taken, under another name or by another workspace (`places.id` is global), made `resolveOrCreatePlace` throw (500 on legs, planned trips and both sheets). It now takes a server id; nothing references a place by client id. The fuzzer seeds a used place id into its known ids.
- Two accepted expenses at the contract's maximum amount summed past the largest safe integer and crashed `/v1/todo`, `/v1/finance/overview` and `/v1/dashboard` (#799). `serializeMinor` now refuses such a total with `422 TOTAL_TOO_LARGE`. Bounding amounts in the contract (a new command version) is still open on #799.
