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

The first property above found a real bug: `localeCompare` calls some different keys equal (`""` and `"\u0000"`, `"a"` and `"a​"`, `"é"` and `"é"`), so the order those keys arrived in leaked into the idempotency fingerprint. Ties now break by code unit; every other key keeps the order stored fingerprints were made with.

Write a property when a rule is "for every …": sums, round trips, order independence, idempotency, a model the system must agree with. Keep examples for specific cases a reader should see.

## Mutation testing (Stryker)

`pnpm mutation` plants small bugs (a flipped `<`, a removed `^` anchor, an emptied string) in the files each package's `stryker.config.json` lists under `mutate`, and runs the tests against each one. A mutant the tests miss "survives". The score is the share killed.

| Package | Mutated | Score when added |
|---|---|---|
| `packages/domain` | `money.ts`, `evidence.ts` | 89.1% before this work, 100% after |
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
| `api-fuzz.test.ts` | Arbitrary JSON to every command; hostile envelopes; for every command version, payloads built from its JSON Schema (`schema-arbitrary.ts`, the same schema `contract-snapshots/` stores) with one hostile edit (a dropped key, a wrong type, an edge number, a NUL, a 10 000-character string, a `__proto__` key); hostile path parameters and query strings to every read `defineRead` registered. It also checks that the generator reaches past validation for at least 90% of commands, so the fuzzer keeps reaching handlers. |
| `differential-replay.test.ts` | The same stateful sequence of commands (branches, expenses, reversals and approvals of earlier expenses, and random commands) to two separate databases, once without retries and once with immediate and late retries in another key order. Every first attempt must answer the same, every retry of a success must replay it, every retry of a refusal must be refused the same way, and both databases must end with the same rows. Planting an idempotency bug (receipts never found) fails it. |
| `found-by-fuzzing.test.ts` | Each failure the fuzzer found, kept as a plain example. |

A new command or read is fuzzed the day it is registered; nothing to add.

CI runs a small number of cases per property inside `pnpm test`. To dig deeper: `pnpm --filter @routiq/api fuzz` (1000 cases per property, about 15 minutes), or set `FUZZ_RUNS=N`. A failure prints the seed and the smallest failing request; replay it with `FUZZ_SEED=<seed>`.

What the first runs found, all fixed with an example in `found-by-fuzzing.test.ts`:

- A U+0000 anywhere in a body reached Postgres, which cannot store it in `text` or `jsonb`: every command answered 500. The HTTP edge (`src/edge.ts`) now refuses it with `VALIDATION_FAILED`.
- Fastify's own errors (an unparseable body, a `__proto__` key, an unknown route) answered in English with no code. They now answer `VALIDATION_FAILED`, `REFERENCE_NOT_FOUND` and the like.
- `lock-period` for a year before 1000 wrote the next period start as `23-12-01` and crashed; year `0000` (allowed by the contract's pattern, but not a calendar year) now answers `VALIDATION_FAILED`.
- `record-meter-reading` on an unknown vehicle hit the foreign key and answered 500; it now answers `REFERENCE_NOT_FOUND`.
