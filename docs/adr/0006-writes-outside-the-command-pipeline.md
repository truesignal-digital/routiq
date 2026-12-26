# Writes outside the command pipeline

Every business write goes through a registered command (`ARCHITECTURE.md` §1,
§5), which gives it a receipt, an audit event and one transaction. Two paths
wrote to the database without a command, and neither was written down, so the
next route that needed to store something had a precedent to copy.

**Authentication state is the one sanctioned exception.** Sessions and
credentials (`apps/api/src/auth/local.ts`: session insert, PIN lockout
counters) are how the server decides who is calling, not business records.
They are written before any actor exists to stamp a command with, and a login
attempt must not produce an audit event per keystroke. They stay outside the
pipeline.

**Amended 2026-12-25 (#962).** So are the devices a person has signed in on
(`sign_in_devices`: a hash of the device's key and its own count of wrong PINs)
and each company's count of wrong sign-ins (`sign_in_failures`), written by the
same `auth/local.ts`. The two commands that already clear a login's lock,
`change-my-pin` and `reset-member-pin`, clear those of its devices too.

**Artifact registration is not an exception.** The upload route inserts the
`source_artifacts` row directly (`apps/api/src/artifacts/routes.ts`). Evidence
files back financial and legal records, so their registration needs a receipt
and an audit event like any other fact. It moves into a `register-artifact`
command once the maintenance work that rewrites that route (#44) has landed;
until then the guard suite (#62) counts it as a known violation (`A16` baseline 1)
that may only go down.

No other adapter, script or route may insert, update or delete business rows
directly. The guard `A16 writes-through-commands` in `tools/guards` (#62) enforces the allowlist:
command handlers, provisioning, schema setup, test fixtures and
`auth/local.ts`. Adding to that allowlist requires amending this record.
(Decided 2026-09-25, trust audit D5.)

**Amended by [ADR-0020](0020-the-console-reads-setup-only.md) (2026-12-25).** The
accounts, sessions and sign-in log of our own staff are authentication state
too, kept in the `platform` schema. Only `apps/api/src/auth/operators.ts` writes
them. That file also adds and disables the `principals` row behind each account.
`A16` allows it and knows the tables of the `platform` schema as well as those
defined with `pgTable(`.

Knowing tables of any Postgres schema, `A16` now also sees the writes of
`telemetry.events` that [ADR-0011](0011-field-telemetry-outside-the-command-pipeline.md)
already allows, so the allowlist names their one writer,
`apps/api/src/observability/telemetry.ts`.

**Amended by [ADR-0022](0022-background-work-in-our-own-table.md) (2026-12-25).** Rows
of `background_jobs` are infrastructure, not business records: they say what the
server still has to do and hold ids only. The runner takes, renews and finishes
them without a command. The change that builds the queue adds its one file to the
allowlist. Whatever a job changes in the business still goes through commands.
