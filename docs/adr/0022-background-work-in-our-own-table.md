# Background work runs from one table of our own

An import must continue after the person closes the page, and an email must not
hold up the command that caused it. Both need work that runs outside a request
and survives a restart. `ARCHITECTURE.md` named pg-boss for this and nothing was
built. We use one small table in our own Postgres, `background_jobs`, and a
runner inside the API process. (Technical decision 2026-12-25; imports and
notifications share it, #918.)

## Decision

- **A job is saved with the change that causes it.** A command adds the job in
  its own transaction, so neither exists without the other.
- **A job holds ids, never content.** No name, amount, address or message text.
  The handler reads what it needs when it runs.
- **It belongs to one company** and has the same row rules as other company
  tables. The runner's owner connection only lists companies: those with work
  due, and the active ones once a minute for the daily jobs. Taking the job and
  doing the work happen inside that company, and a handler never gets the owner
  connection.
- **At least once, never exactly once.** A handler can run twice for one job and
  must be safe when it does. An import is safe because each row's command
  takes its idempotency key from the import row, so the database refuses a second
  save ([ADR-0021](0021-a-company-brings-its-own-files.md)). Skipping rows that
  already have an executed command only saves time. An email gives the provider
  the job id as its idempotency key.
- **A lease, not a held lock.** The runner takes a job for a minute and renews it
  while working. If the process dies, the lease ends and the job is taken again.
  Every renewal and result checks that the runner still holds the lease.
- **No step is waited for longer than five minutes.** One call that never
  answers would otherwise stop its kind of job for every company. The step is
  told to stop, counts as a failed try, and the runner goes on. A step told to
  stop can still be going when the next try starts.
- **Small steps.** An import saves one row per step, so other requests and other
  companies get their turn. Each kind of job has its own turn too: a long import
  does not delay an email.
- **A failure is tried again later, then stops and stays visible** with an error
  code. A step that made progress resets the count.
- **Not every stop is a failure.** A handler can also answer "again at this
  time", which does not count as a try: a daily email limit is used up until
  tomorrow. Or "finished, nothing to do": the notice was already read, or email
  is off on this server.
- **Business writes still go through commands.** Only the job rows themselves are
  written directly, by one file ([ADR-0006](0006-writes-outside-the-command-pipeline.md)).

## The table

| Column | Meaning |
|---|---|
| `id`, `workspace_id` | |
| `kind` | `run-import`, `send-email`, … |
| `subject_id` | The record the job is about |
| `once_key` | Optional. The company never gets two jobs of this kind with the same key, finished or not: one email per notification, one scan per day |
| `exclusive_key` | Optional. The company has at most one job with this key that has neither finished nor failed: one running import. A failed import does not block the next one |
| `run_after` | Not before this time |
| `attempts`, `lease_token`, `lease_until` | The current try |
| `last_error_code` | Stable code, no message text |
| `finished_at`, `failed_at` | How it ended |
| `created_by_command_id` | Empty for scheduled work |
| `created_at`, `row_version` | |

A daily scan is an ordinary job. The runner adds one per company and day, and
`once_key` keeps it to one when two processes try. The day is the company's own
local day, from its time zone, not the server's.

## Built, and still to build

The table and the runner are built (#918), in `apps/api/src/jobs/`. No kind of
job is registered yet: imports and notifications each add their own to
`definitions.ts`.

## Alternatives

- **pg-boss.** Proven, with scheduling and retries included. It brings its own
  schema and migrations outside our row rules, and a dependency to keep up to
  date, for a few jobs a day. The handlers would not change if we moved to it.
- **A separate worker process.** Useful when jobs slow the API down. The lease
  already allows it, so it can come later without a new design.
- **Redis or a cloud queue.** One more service to run and back up, and the job
  could no longer be saved in the command's transaction.
- **A timer that looks for unfinished imports.** Enough for imports, and every
  new need would write its own retries and restarts.

## Consequences

- The runner starts with the server, not in tests, which call one step directly.
- A job starts within a few seconds, not at once.
- Finished jobs are kept. Nothing deletes them yet.
- Guard `A16` allows direct writes in `jobs/queue.ts` and nowhere else in the
  runner.
- A step that fails is tried again after 10 seconds, 1 minute, 5 minutes, 30
  minutes and 2 hours, then stops.
