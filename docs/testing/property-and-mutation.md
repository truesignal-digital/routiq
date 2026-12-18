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
