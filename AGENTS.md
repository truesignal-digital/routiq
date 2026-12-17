# AGENTS.md — ROUTIQ

Rules for every coding agent working in this repository (Claude Code sessions and their sub-agents; Claude models only: Fable orchestrates and reviews, Opus implements). `CLAUDE.md` imports this file. Before changing anything under `apps/web/`, also read [`apps/web/AGENTS.md`](apps/web/AGENTS.md).

## How trust works here

The codebase is the agent's memory: agents copy whatever patterns they find nearby, so one workaround copied a few times becomes the pattern. Every recurring mistake gets fixed at the highest rung that works:

1. **Architecture**: types and APIs that make the mistake impossible to write.
2. **Static checks**: guards, compiler flags and CI gates that fail the build.
3. **Guidance**: this file and the skills. Agents usually follow it and sometimes skip it.
4. **Human review**: the first rung to break as PR volume grows.

When a bug or review finding reveals a class of mistake, fix the instance and ask which rung stops the class. The current plan and its reasoning are in [`docs/audits/2026-09-25-trust-audit.md`](docs/audits/2026-09-25-trust-audit.md).

## Project

**ROUTIQ** is a vehicle-centered fleet operations and spending-traceability platform for Cameroon. The first target is companies managing their own internal fleets; preserve the existing trucking and passenger-transport pilots/presets. Trip revenue is not required for an internal fleet to obtain value. French-first with English support, intermittent connectivity and low-end Android shape delivery; offline recovery is a requirement, not a blanket claim of implemented behavior. **`ARCHITECTURE.md` is the authoritative design document — consult it before any non-trivial design decision; section references below point into it.** The [vehicle workspace v1 contract](docs/reference/vehicle-workspace-v1.md) distinguishes existing fields from planned additions and defines cost/read boundaries.

## Commands

pnpm workspace monorepo (never npm/yarn). Node ≥ 24.

```bash
pnpm typecheck                    # all packages (tsc --noEmit)
pnpm lint                         # repo guards (tools/guards); see "Guards and the ratchet"
pnpm lint:tighten                 # lower guard baselines after you remove violations
pnpm format                       # Biome-format the files committed since origin/develop (guard L2); one file: pnpm exec biome format --write <file>
pnpm verify --help                # run and drive the real app on an isolated slot, with evidence (skill: verify-routiq)
pnpm observe report               # what happened in the field: command ledger + web telemetry (ADR-0011), read-only
pnpm metrics                      # first-load size against its ceilings (after a web build)
pnpm merge-gate <pr> --sha <head>  # may an agent merge this PR into develop without the owner? (tools/merge-gate.ts)
pnpm perf run --slot N            # the performance ledger on a built slot (pnpm verify up --built); docs/performance/README.md is before vs today
pnpm scorecard take --days 30      # delivery scorecard: cost, reliability, quality, speed (docs/scorecard/README.md)
pnpm test                         # all packages (vitest run)
pnpm mutation                     # mutation testing on the pure core (Stryker); docs/testing/property-and-mutation.md
pnpm --filter @routiq/api test     # one package
pnpm --filter @routiq/api exec vitest run src/server.test.ts   # single test file
pnpm db:generate                  # drizzle-kit generate (from apps/api/src/db/schema.ts)
pnpm db:migrate                   # drizzle-kit migrate
docker compose up -d              # Postgres 17 on localhost:5435
docker compose -p routiq-appliance --profile appliance up   # ROUTIQ cold start (§6a guard 4): API :3001 + Postgres (user/pass/db: routiq/routiq/routiq_dev); its own volumes, not the dev database
```

- Env: copy `.env.example` → `.env` (`DATABASE_URL` points at port **5435**, not 5432; API `PORT=3001`).
- API tests start their own Postgres through testcontainers, so Docker must be running.
- Dev servers (`pnpm --filter ... dev`) — assume already running; don't start them.
- Dependency versions were deliberately pinned against the registry (ARCHITECTURE.md §8) — don't bump without reason. TypeScript 7 (native compiler), Zod 4 (`z.uuid()`, `z.iso.date()` — not the Zod 3 spellings), Tailwind 4 (CSS-first config, no tailwind.config.js), Drizzle 0.x (pin exact).
- **UI headless layer is Base UI (`@base-ui/react`), NEVER Radix.** shadcn components use the `base-nova` style configured in `apps/web/components.json` — vendor via the shadcn CLI so it resolves Base UI-backed versions; adding any `@radix-ui` package is a bug.

## Layout

| Path | Package | Role |
|---|---|---|
| `apps/api` | `@routiq/api` | Fastify command API + Drizzle schema/migrations |
| `apps/web` | `@routiq/web` | Vite + React 19 PWA |
| `packages/contracts` | `@routiq/contracts` | Zod command envelopes + payload schemas — shared by API, web, offline sync, future AI |
| `packages/domain` | `@routiq/domain` | Pure domain logic (money, invariants); no I/O deps |
| `tools` | `@routiq/tools` | Repo guards (`tools/guards`) and agent tooling; never imported by app code |
| `ops/backup` | (bash, not a package) | Backups of a deployed stack: pre-deploy and nightly backup, restore drill, encrypted off-box copy, restore. Runbook in its `README.md` |

TypeScript strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` + `verbatimModuleSyntax` (`tsconfig.base.json`). ESM everywhere; intra-package imports use `.js` extensions. No `any`, no `@ts-ignore`; `@ts-expect-error` only in type tests.

## Architecture (the big picture)

**One command layer, one write path** (§1, §5). Every mutation — web form, offline sync, CSV import, future AI agent — is a named, versioned command (`register-asset.v1`) through the same pipeline: authenticate → authorize → module check → idempotency → schema → optimistic concurrency → invariants → approval rules → **atomic commit** (records + command receipt + append-only audit event in one transaction). No adapter writes to the database directly. The one sanctioned exception is authentication state (sessions and credentials in `apps/api/src/auth/local.ts`); artifact registration in `apps/api/src/artifacts/routes.ts` still writes directly and is due to become a `register-artifact` command. Reads are plain REST/SQL views (CQRS-lite, no projections).

HTTP writes use `POST /v1/commands/:name` with `{ version, envelope, payload }`. The generic `POST /v1/commands` (name in the body) was removed (ADR-0015); `GET /v1/commands` is the command catalog.

Adding a command touches three places:
1. **Payload schema** in `packages/contracts/src/commands/<name>.ts` — Zod object composing `commandEnvelope` from `envelope.ts`, plus a co-located test.
2. **Handler** in `apps/api/src/commands/` — implements `CommandDefinition` from `dispatcher.ts`, registered via `registerCommand`. `execute` runs inside one transaction.
3. **Catalog check** — the command catalog and approval defaults in §5.1 (26 commands are registered today); match its naming and approval semantics. Every workspace command needs a catalog approval default and an offline-queueability declaration (`commands/registry.test.ts` enforces both).

Never change the payload shape of a shipped command version. Add `vN+1` with a compatibility handler for `vN`, as `provision-workspace` v1 → v2 did (#20).

Each registered `name.vN` has its payload's JSON Schema stored in `apps/api/src/commands/contract-snapshots/`. `contract-snapshots.test.ts` fails when a version has no snapshot, when a snapshot has no handler, or when the current schema rejects a payload the stored one accepted (a removed field, a newly required field, a removed enum value, a type change, a tighter bound). Widening passes. After adding a command version or widening one, run `pnpm --filter @routiq/api contracts:snapshot` and commit the files it writes. Never write a snapshot by hand; the script refuses to rewrite a narrowed one.

**Command envelope rules** (`packages/contracts/src/envelope.ts`): tenant, actor, and branch scope are NEVER accepted from the client — the server derives them from auth. The dispatcher refuses a request naming them anywhere in its body (`VALIDATION_FAILED`, `packages/contracts/src/client-scope.ts`), and an identity-shaped payload field that names a target (`branchId`, `principalId`, `branchScope`) needs an entry in `SCOPE_TARGETS` (`commands/registry.test.ts`) saying what it points at. Envelope carries `commandId`, `idempotencyKey` (workspace-scoped unique; exact retry returns original result, same key + different payload → 409), `origin`, optional `expectedVersion`, `sourceArtifactIds`.

**Reads** are GET routes in `apps/api/src/reads/`, running inside `inWorkspace`. Every read is registered with `defineRead` (`reads/define-read.ts`), which requires its gates: the module it belongs to, the roles allowed to see it, and the branch scope of the caller. A `/v1` GET registered any other way fails the server's boot (`server.ts`). Reads that skipped a gate caused #40, #58 and #59. List reads use `listQuery`/`listResponse` with keyset cursors from `reads/cursor.ts` (ADR-0003). Business days come from `reads/business-date.ts` (workspace time zone).

## Non-negotiable invariants (§3.4, §4.1)

- **Money:** minor units + `char(3)` currency; `bigint` in the database and domain, a safe integer (`moneyMinor = z.number().int()`) on the wire. **XAF has exponent 0 — 1 XAF = 1 minor unit; never divide by 100.** Use `moneyMinor` from contracts and `packages/domain/src/money.ts`.
- **Tenant isolation:** `workspace_id` on every tenant table; composite tenant FKs (`FOREIGN KEY (workspace_id, asset_id)`) so cross-tenant references are structurally impossible. New tables need explicit GRANTs to `routiq_app` in their migration (`db/grants.test.ts`).
- **Append-only corrections:** approved/posted financial and stock records, meter readings, documents, and notes are never edited — corrections supersede or reverse (`superseded_by_id`, `reverses_entry_id`), preserving the original. Posting amounts are SIGNED so reversals subtract. (UI edits vs corrections: ADR-0008.)
- **Postings sum exactly to their entry;** one canonical cost posting per economic fact.
- **Warn, don't block:** activity close with missing data sets completeness `COMPLETE_WITH_EXCEPTIONS`; period lock is the strict boundary. Reports never invent missing values.
- **Provenance:** every business row carries `created_by_command_id`; UUIDs are client-generatable (offline requirement); `row_version` on every mutable table.
- Lifecycle status ≠ availability; no new operational records after SOLD/RETIRED/WRITTEN_OFF.
- **Errors:** API errors are stable codes (`packages/contracts/src/errors.ts`), never English strings.

## Constraints that shape implementation choices

- **Offline is command replay, not sync protocol** (§6): the planned PWA outbox holds immutable envelopes replayed as idempotent calls; it is not built yet (`apps/web/src/commands/store.ts`). Facts captured offline are accepted with discrepancy flags; decisions (approvals, locks, releases) always need the server.
- **On-prem topology B must stay cheap** (§6a): auth behind a thin interface, storage via S3 API only (no Supabase-specific runtime features in business code; `@aws-sdk/*` only in `apps/api/src/storage/`), `docker-compose.yml` must run the full stack cold — it's the distribution artifact.
- **AI-ready, not AI-dependent** (§7): no business handler imports an AI provider SDK; AI lands later as a restricted principal using the same commands.
- **i18n:** fr-CM default, en switchable; no sentence concatenation.
- **Deliberately deferred** (§13): no event sourcing, no CRDTs, no microservices, no configuration engine, no payroll/GPS/ticketing. Don't reintroduce them; template variance is data (categories, required-field lists, `custom_values` JSONB), not code.
- **Project-scoped names:** nothing in this repo names another project or a personal host. Cross-project wiring lives in box env files, not here.

## Product direction (decided 2026-10-04)

The UI consistency system and the product direction live in [`docs/design/consistency/`](docs/design/consistency/README.md): rules in `README.md`, mockups in the HTML pages (open `index.html`). Follow them for any UI or new-feature work; change them in the same PR when a decision changes.

- **Core vs modules.** The application is its core: shell and navigation, sign-in, roles and branch scope, branches, personnel, parties (customers and suppliers), approvals, history, categories and presets, company settings, the design system. Everything else is a module behind a module code (`packages/contracts/src/modules.ts`). A module declares its sidebar rows, the tabs, buttons, fields and Home cards it adds, its commands, reads and roles, and what disappears when it is off. Core never imports a module. Turning a module off hides its UI and keeps its data. When unsure, make it a module.
- **Presets pick defaults.** Trucking, bus (passenger) and internal fleet presets choose default modules and words. Modules are entitlements the vendor grants (ADR-0005); tenants see a read-only "Your modules".
- **Planned modules:** the team's request list is scope, built in the owner's order ([ADR-0014](docs/adr/0014-the-team-request-list-is-scope.md)): Stock (receipts only, go-live) with the supplier list, then km from any odometer reading, then Notifications (in-app and email), then the rest of the list, Customers last. Also planned: Scheduling (a PLANNED trip status, a Planning tab inside Trips, the driver's schedule) and Parcels. Later: purchase orders, task duration, Partners, Ticketing. Build one module at a time.
- **Platform console:** a separate web app on a `console.` subdomain for vendor operators only, built on the existing platform-scope commands (`provision-workspace`, module toggles). It shows tenant setup and health, never tenant business data; support access needs the tenant administrator's time-boxed consent.
- **Feature map is the truth** about what exists (`docs/design/consistency/featuremap.html`, to become a `features/catalog.ts` with a test). Every feature PR updates its row.
- **UI decisions:** neutral theme; a company may set its logo and accent colour while "powered by ROUTIQ" stays; navigation and actions are scoped by role (the six team roles); five page archetypes; six form layouts; list rows (not cards) on phone.

## Definition of done for a feature PR

1. The contract lives in `packages/contracts` with a test, and any shape change to a shipped command is a new version.
2. Writes go through `registerCommand`; reads check module, role and branch scope.
3. The UI follows the paved paths in `apps/web/AGENTS.md`.
4. `pnpm typecheck`, `pnpm lint` and `pnpm test` pass, and no guard baseline went up.
5. The PR targets `develop`, and its body has a **Walkthrough video** section linking a recording that shows the feature working in the app and nothing around it breaking. English app UI and English captions. The default is a reel: `pnpm verify drive flow:<name> --reel`, plus `pnpm verify reel --before <base run>` when behaviour changed (skill: verify-routiq). A long narrated walkthrough only when the owner asks.
6. Review is the last step of the work, not a request: when the PR is open and CI is green, the author starts the different-model review itself, without being asked, and fixes and re-reviews until it approves or a blocker needs the owner. A reviewer using a different model from the author runs `.agents/skills/code-review/SKILL.md` against the linked issue and exact current PR head. The report records author/reviewer models, base/head SHAs, one verdict per acceptance line, file:line evidence, and reproduction steps for blockers. Link the report in the PR body. Missing spec or unverified acceptance prevents approval. Runtime reports, including Sentry intake reports, must first be triaged into reproducible behavior and explicit acceptance criteria; telemetry and a review video alone do not approve a fix.
7. While testing, review the rest of the app for anything that looks wrong or broken. File each finding as its own issue (labels `walkthrough-finding` and `needs-triage`) or its own PR, and never fix it inside the feature PR. List them under **Found while testing**, or write "none".

## Observability

`pnpm observe report` reads the command ledger (every write: outcome, failure code, user and server time, `duration_ms`) and field telemetry (`telemetry.events`: errors, devices, vitals, journeys; ADR-0011). Prove performance in the lab (`pnpm verify ... --throttle phone`); use the field for errors, refusals and real devices.

## Guards and the ratchet

Performance is ratcheted too. `pnpm perf run` measures every screen on the pilot-phone profile against `tools/perf/ceilings.json`; a PR that makes the app faster runs `pnpm perf run --record` and `pnpm perf tighten`, and a slower number needs `pnpm perf raise <metric> --reason "..."`. First-load size is ratcheted the same way: `pnpm metrics` in CI, `pnpm metrics tighten` to lock a gain in, and `pnpm metrics raise <metric> --reason "..."` when growth is worth it (a hand-edited ceiling fails).

`pnpm lint` runs the rules in `tools/guards/rules.ts`. Each rule names a mistake that must not spread and says what to do instead. Known violations are counted per file in `tools/guards/baselines.json`, and those counts may only go down:

- A new violation fails, and so does a violation in a new file.
- When you remove violations, the count drops below its baseline and `pnpm lint` fails until you run `pnpm lint:tighten` and commit the lower baseline. That locks the improvement in.
- If a guard blocks you, change the code, or stop and ask. Never edit a rule to let your change through, never delete a rule, and never raise a baseline by hand. The only exception is an ADR in `docs/adr/`, cited by a `Trust-Exception: ADR-NNNN` commit trailer. The `ratchet` PR check enforces this: it runs the base branch's copy of `tools/ratchet.ts` and fails on a raised baseline, a removed rule, removed lines in the guard machinery, a new `.scratch/` file, or a metrics/perf ceiling raised without the record `pnpm metrics raise` / `pnpm perf raise` writes. It accepts only a trailer whose ADR exists.
- Biome runs as three of these guards (`tools/guards/biome.ts`): `L1 biome-lint` (Biome's recommended rules, its React and test domains, and the GritQL plugins in `tools/guards/biome-plugins/`, configured in `biome.json`), `L2 biome-format` (one count per file the formatter would change) and `L3 no-biome-suppressions` (`biome-ignore` comments). New files must be clean and formatted; old files format as they are touched (`pnpm exec biome format --write <file>`), except protected guard files, which the ratchet would read as rewritten. The ratchet also reads `biome.json` with an allow-list: a setting may be removed or rewritten only to a stronger severity, and a new setting passes only when it adds a plugin, brings files into scope, or turns a rule, group or domain on; anything else needs a Trust-Exception (and raising a severity on an existing line still counts as rewriting protected machinery). A pattern that needs syntax, not a line regex, is a GritQL plugin.
- When a bug or review finding shows a new class of mistake, add a rule for it, with a case in `tools/guards/rules.test.ts`.

## Repeated mistakes and what stops them

Each row is a mistake agents made at least twice here, paired with what now fails when it comes back. When you are corrected for a mistake that has a row but nothing failed, fix the enforcement in the same change.

| Rule | Enforced by | Evidence |
|---|---|---|
| A migration takes the next free number in `apps/api/drizzle`, with one matching journal entry, a later `when`, and its snapshot chained. If develop took your number, merge it and renumber yours after develop's last. | Guards `M1 migrations-numbered-once` and `M2 migrations-after-develop` (`pnpm lint`, CI job `ci`). M2 compares with `origin/develop` as last fetched, so fetch before you lint. | 0018 (`be5780a`), 0030 (#111), 0032 taken by #111, #117 and #123 |
| Web tests wait for async UI with `findBy*` or `waitFor` and the shared wait in `apps/web/src/test-setup.ts`. A slow CI runner is not fixed by raising `testTimeout` or adding per-call timeouts. | `configure({ asyncUtilTimeout })` in `test-setup.ts`; `src/test-setup.test.tsx` fails if it goes (`pnpm test`, CI job `ci`). | #67, #120, #132 |
| An API test that runs a migration's SQL gets its own database: `createTestApp({ isolated: true })`. Backfills write to every workspace, and test files share one database in parallel. | Guard `T1 migration-sql-in-own-database` (`pnpm lint`, CI job `ci`). | #104; three test files ran backfills on the shared database |

## Git and PRs

- Branch off `develop`; open PRs into `develop`. Never push to `develop` or `main` directly or force-push a shared branch.
- An agent merges its own PR (a `claude/` branch) into `develop` without being asked once `pnpm merge-gate <pr> --sha <head>` passes (owner decision 2026-12-14: strict gates, risky paths wait). The gate (`tools/merge-gate.ts`) requires the newest run of every check on the head green, with `ci`, `ratchet` and `review-binding` succeeding; `review:approve` and no `review:changes`; a report comment on the PR whose header names the current head and a reviewer from another model family than the author, whose first verdict is exactly APPROVE, and whose acceptance table has every verdict cell PASS; and GitHub's merge state clean. Its `OWNER_PATHS` list (migrations, `db/`, auth, the command pipeline and envelope, guard and merge machinery, CI, hooks, any `AGENTS.md`/`CLAUDE.md`, the review procedure, dependencies and build config, env and deployment files) and a Trust-Exception make a PR wait for the owner to ask for its merge in words; only then prefix the merge with `ROUTIQ_OWNER_REQUESTED=<pr>`, which lifts those rules and nothing else. That prefix is honour-based: nothing checks the owner asked, so typing it without their request breaks this rule. Any other PR merges only when the user explicitly requests it. The git-guardrails hook runs the gate on every `gh pr merge`, accepts a merge only in one form, `gh pr merge <number> [-R owner/name] --merge|--squash|--rebase --match-head-commit <sha>`, and blocks the auto-merge API, which would merge past it.
- Merge rule for humans and agents: merge only with green `ci` and evidence/ratchet checks when present, resolved blocking findings, and `review:approve` backed by a different-model report for the current base/head SHAs. Every acceptance line must PASS. `review:changes` blocks merge. Any new commit invalidates approval; remove stale approval before requesting another review. Re-fetch the live PR before merging and bind the merge to its reviewed head SHA. CodeRabbit summaries, skipped reviews and a green status alone are not independent acceptance review.
- `pnpm install` points git at `.githooks/`: `pre-push` refuses pushes to `main` and `develop` and runs `pnpm typecheck && pnpm lint` first. Never bypass it with `--no-verify`.
- Claude Code sessions run `.claude/hooks/git-guardrails.ts` before every Bash command. It blocks pushes to `main`/`develop`, force pushes, remote branch deletes, `--no-verify`, `reset --hard`, `clean -f`, `branch -D` and `checkout .`/`restore .`. It allows `gh pr merge` only into `develop` with `--match-head-commit <sha>` and never with `--admin`; merges into `main` stay with the owner.
- The `review-binding` PR check (`tools/review-binding.ts`) fails while `review:approve` is on and the body's `Reviewed head SHA:` is not the current head, the author and reviewer models are the same, or no report is linked. It reruns when labels change.
- The `pr-evidence` PR check fails a PR that changes `apps/web/src` or `apps/api/src` (tests excepted) unless its body links a walkthrough video or says "Walkthrough video: not recorded (reason)", and has a "Found while testing" list or "none".
- `.github/branch-protection.json` records the required GitHub settings for `main` and `develop`: a PR, current green `ci` and resolved conversations, including for administrators. GitHub requires no separate approving review or latest-push approval; independent review remains mandatory through the report/label rule above. Read back the live API settings before claiming protection. GitHub does not enforce model identity, report SHA or `review:approve`; the human or authorized agent merger checks them. See `docs/agents/review-workflow.md`.
- Commit messages: short imperative subject; body only when the why isn't obvious.
- Write PR bodies with the `pr` skill (`.agents/skills/pr/SKILL.md`).
- Issues live in GitHub (`docs/agents/issue-tracker.md`). `.scratch/` is read-only history; add nothing there.

## Agent skills

### Issue tracker

GitHub Issues on `truesignal-digital/routiq` via `gh` CLI. See `docs/agents/issue-tracker.md`. Legacy specs remain under `.scratch/`.

### Triage labels

Default five roles, label string = role name (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/` at repo root. See `docs/agents/domain.md`. Use the glossary's terms; don't drift to the synonyms it lists under _Avoid_.

### Standing briefs

An outcome an agent owns over many sessions, in `docs/agents/briefs/`. A session takes one only when the owner names it: [`speed-and-evidence.md`](docs/agents/briefs/speed-and-evidence.md).
