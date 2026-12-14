# The generic command route is removed

`POST /v1/commands` (the command name in the body) is gone. Every write is
`POST /v1/commands/:name` with `{ version, envelope, payload }`. This replaces
ADR-0002 and ends the plan in ADR-0007 early.

ADR-0007 planned four steps: stop the spread, move every in-repo caller, log
outside callers for two weeks, then delete. Steps 1 and 2 are done: the last
32 test callers moved to named routes (#787), so nothing in this repository
calls the generic route. The owner decided on 2026-12-14 to skip the two-week
measurement and delete it now:

- The web client has used named routes since ADR-0002.
- The offline outbox is not built yet (`apps/web/src/commands/store.ts`), so no
  device holds envelopes in the old shape.
- Provisioning and seeding scripts dispatch in-process, not over HTTP.

What changes:

- The route returns 404. `GET /v1/commands`, the command catalog, stays.
- A client still sending the old shape needs only a URL change: move `name`
  from the body into the path. The dispatcher already ignores a `name` left in
  the body of a named call.
- The `A18 named-command-routes` guard keeps refusing the literal, so the old
  shape cannot come back through a test or a script. Its one remaining count is
  the test that proves the route is gone.

If an outside caller appears after this, it gets a named route like every
other client, not a revived facade (as ADR-0007 already said).
(Owner decision 2026-12-14.)
