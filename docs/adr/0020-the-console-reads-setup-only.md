# The Console reads a company's setup, never its business

Our team needs one place that lists every company on ROUTIQ and switches its
modules on or off. Today that is a command run on the server
(`apps/api/scripts/entitlement.ts`). This record defines the **Console**: a
separate web app for our own staff, what it may read and change, and how staff
sign in. It extends [ADR-0005](0005-module-entitlements-are-platform-scope.md),
which left module changes to the command line, and amends
[ADR-0006](0006-writes-outside-the-command-pipeline.md) for staff sign-in.
(Owner decisions 2026-10-08 and 2026-12-25; the owner approved this record on
2026-12-25, #360. Built: staff sign-in and the database role, #364; the
companies and their module switches, #366.)

One rule decides the rest: access to the Console never brings access to a
company's trips, money or customers.

## Decision

**A separate app, server process and database role**

- The Console is its own web app (`apps/console`) on its own host. The host name
  comes from the environment and the Console works under any name. No screen of
  the company app links to it or contains it.
- Its server is a second process from the same codebase and image, with its own
  routes and **its own environment file**. That file holds one database URL, for
  the role `routiq_console`, and never the owner's. The file the other services
  share holds the owner's password, so the Console cannot use it. The Console
  server refuses to start as any other role, or when an owner URL is present.
- `routiq_console` is no superuser, does not bypass row rules, and is granted
  only what the table below lists. PostgreSQL refuses everything else, so a
  mistake in a Console route cannot show a trip.
- Each table it reads gets a row rule that lets this role see every company.
  Receipts and history also get a **restrictive** one that caps what it sees and
  adds there. The existing `tenant_isolation` rule applies to every role, so
  without the cap a Console query that set `app.workspace_id` would read that
  company's own receipts and history. A finished receipt cannot be changed.
- It has no grant on `principals`. That table has no row rules and holds the name
  of every person in every company. Our staff's names come from the `platform`
  schema below.
- Console reads do not use `defineRead`, which scopes a read to one company, a
  role and branches. They get a declaration of their own that names the fields
  returned: a field outside it is taken out of the answer, and the server refuses
  to start with an undeclared route. `CLAUDE.md` names this exception.

**What it reads and writes**

| Data | Console |
|---|---|
| Company name, code, type (enabled presets), creation date | Reads |
| Branches: name, code, active or not | Reads |
| Module Entitlements | Reads; changes through `enable-module` and `disable-module` |
| Our own module and preset changes: who, when, why | Reads the history rows, and the receipts of module changes. A module change adds both and completes its receipt |
| Our staff's names, accounts, sessions and sign-in log (`platform`) | Reads the names; reads and writes accounts and sessions to sign people in; only adds to the log |
| What provisioning and `appoint-director` recorded | No: they hold names and usernames of a company's people |
| Vehicles, trips, money, people, customers, suppliers, stock, documents, notes, the company's own history | No |
| Counts, totals or last-activity dates taken from any of those | No |

- A new column or table for the Console changes this table first. Health figures
  (#370) need their own rows here, listed one by one, before anything is granted.
- Module changes are the only business writes. They use the platform commands the
  command line already uses, with the same receipts, history and dependency
  refusals. Provisioning, a company's type and `appoint-director` stay on the
  command line.
- **Vehicles is always on.** The module commands refuse to turn it off, and
  `provision-workspace` refuses to create a company without it (#903). Both refuse
  in the handler, in every version, so the Console and the command line follow the
  same rule. The module's manifest says so (`alwaysOn`). A company that already has
  it off stays as it is until we turn it on.
- **Every switch from the Console or the command line needs a reason.**
  `enable-module` and `disable-module` gain a v3 that requires one. The Console
  accepts v3 only, and the command line moves to v3 with `--reason`. v2 stays
  registered, because a shipped command keeps working.
  The reason is saved in the company's own history, so the form says the company
  may read it. The company sees that ROUTIQ made the change and when, never which
  of us did.
- The Console shows no price and no plan. Invoicing is by hand.

**How staff sign in**

- One named account per person, tied to that person's `VENDOR_OPERATOR`
  principal. The Console checks the person against that account, not against
  `principals`. A company's App Access is refused, and a staff account opens
  nothing in the company app.
- A password of at least 12 characters, then a six-digit code from an
  authenticator app. The server creates no session until it has checked both.
  The step between them expires after 5 minutes and opens nothing.
- A code works once. Five wrong passwords or codes in a row lock the account for 15
  minutes. Fifteen wrong codes within 30 days close it until it is reset, even with
  good sign-ins in between. A code can only be tried after the right password, so
  fifteen wrong ones mean that the password is probably stolen.
- The password step has one answer for a wrong password, an unknown username and a
  locked or closed account. The PIN sign-in of the company app does tell them apart,
  so it is not the model here. Every answer takes at least half a second, so the
  time it takes does not tell them apart either.
- A session ends after 8 hours, at sign-out, or when the account is disabled or
  reset. The server checks it on every request, and every full sign-in creates a
  new one. Its cookie is HttpOnly, Secure and SameSite=Strict, and its name starts
  with `__Host-`, so another site on the same parent domain can neither read nor
  plant it. No other origin may call the Console's server, and each write also
  checks the request's `Origin`.
- Accounts are created, reset and disabled on the server's command line, which
  prints a one-use setup link valid for one hour. The person chooses their own
  password and scans their own code. A reset ends the old password, authenticator
  and sessions at once. A lost phone takes the same route. There is no recovery
  screen and no shared account.
- The authenticator secret is stored encrypted, with a key from the Console's
  environment file. Passwords, session tokens and setup links are stored hashed.
- Accounts, sessions and an append-only log of sign-in events live in a schema of
  their own, `platform`, which the role `routiq_app` cannot use. They cannot be
  commands: a receipt belongs to a company, and these belong to none.
- The command line has an identity of its own (#364): the `VENDOR_OPERATOR`
  principal that belongs to no account, so it never signs a change with a
  colleague's name. It keeps the principal it had before the accounts, because a
  repeated command is recognised only under the principal that sent it first.

**Support access is a separate thing, not built (#372)**

- To help inside a company we need that company's consent. Its Director grants
  it in the company app, to one named person, for at most 24 hours, and can end
  it at any moment. Only a Director sees the whole company, so nobody else can
  consent for all of it.
- It is read-only, and each use is recorded both in the company's history and in
  ours. It will use its own path and role. `routiq_console` never gains it.

**A company that runs ROUTIQ on its own server never gets a Console** (owner
decision 2026-12-25). We set its modules from the command line at delivery, and
`routiq_console` has no password there, so nobody can sign in with it.

## What this changes in the plan

Earlier issues and the mockup (`docs/design/consistency/vendor.html`) promised
more than this record allows.

| Planned | Now |
|---|---|
| The company page shows its administrators (#366) | It shows no person of the company. We ask the company who they are |
| Change a company's type in the Console (#366) | On the command line; the Console shows the type |
| Users, record counts and last activity per company (#370) | Not granted. Each figure needs its own row in the table above first |
| Set up a company, add a branch, reset an administrator's PIN from the Console (mockup) | Setting up stays on the command line. Branches and PINs stay with the company; a Director's own forgotten PIN has no reset yet (#902) and will get one on the command line |
| Add our own staff on an Operators page (mockup) | On the command line, since an account opens every company |
| Suspend or export a company (mockup) | Not decided here; each needs a change to this record |
| Any administrator of the company allows support access (#372) | Its Director only |
| A Console on a company's own server (HANDOFF, 2026-10-08) | Never. The Console runs on our own server only |

## Tests that hold this

| Test | Proves | Issue |
|---|---|---|
| `apps/api/src/db/console-grants.test.ts` | `routiq_console` is refused on every table and column not listed above, including new ones and `principals`. It sees module receipts, and our own module and preset history, and no other receipt or history row, even with `app.workspace_id` set. It cannot write any other kind of receipt or history row | #364 |
| `apps/api/src/console/boot.test.ts` | The server refuses to start as another role or with an owner database URL | #364 |
| `apps/api/src/console/access.test.ts` | A route that does not say who may call it, and which fields it returns, refuses to start; a field outside them never leaves the server | #364, #366 |
| `apps/api/src/auth/operator-login.test.ts` | A company's App Access is refused. A password alone opens nothing. A code cannot be reused. Wrong tries lock the account; fifteen wrong codes in 30 days close it, and wrong passwords never do. An unknown username and a locked account get the same answer, after the same wait. Expired, signed-out, reset and disabled sessions are refused. A write from another origin is refused. The command line signs as its own principal | #364 |
| `apps/console/src/auth/operator-session.test.tsx` | No Console page renders without a full session | #364 |
| `apps/api/src/reads/platform-tenants.test.ts` | No response carries a field outside the table. The history shows our own changes only | #366 |
| `apps/console/src/tenants/TenantScreen.test.tsx` | A switch names its company and module, asks for a reason every time, waits while another module holds it, and claims a change only once it has read it back. No price | #366 |
| `apps/api/src/commands/module-toggle.test.ts` | Company roles are refused (#362, exists). v3 refuses a switch without a reason; v2 still works. Vehicles cannot be turned off in any version. A Console session can send only the two module commands, and only as v3. A switch changes one company only | #362, #366, #903 |
| `apps/api/src/commands/provision-workspace.test.ts` | No version creates a company with Vehicles off | #903 |
| `apps/api/src/reads/platform-health.test.ts`, `platform-audit.test.ts` | Health figures come from the listed measures only and never open a record; our own history shows no company data | #370 |
| `apps/api/src/support/access.test.ts` | Support access needs the Director's consent for that person and company, expires, ends at once when stopped, cannot write, and is recorded on both sides | #372 |

## Guards that hold this

The change that builds sign-in (#364) edits the guard files. No rule is removed
and no baseline goes up.

| Guard | Change | Why |
|---|---|---|
| `B2` | New: the two web apps never import each other's screens, session or data, the company app never loads the Console's sign-in contract, and the Console's server never opens the company server's database | They are two apps |
| The screen rules (text, dates, amounts, colours, touch size) | They read `apps/console` as well as `apps/web` | The Console is held to the same design system. Its own `lib/format.ts` is its one place for dates, as `apps/web` has one |
| `A16` | Knows the tables of any Postgres schema, and allows two more files to write: `auth/operators.ts` and `observability/telemetry.ts` | [ADR-0006](0006-writes-outside-the-command-pipeline.md), [ADR-0011](0011-field-telemetry-outside-the-command-pipeline.md) |
| `tools/pr-evidence.ts` | A change to `apps/console` needs evidence too | Same rule for both apps |
| `tools/merge-gate.ts` | `apps/api/src/console/` waits for the owner | It decides what our own staff may reach |

## Alternatives

- **An admin page inside the company app.** One app fewer. But one sign-in page
  would then open both a company and every company, and a mistake in a permission
  check would show our tools to a customer.
- **Use the owner credential and guard it in code.** No new role to maintain. But
  that credential reads everything, so each new route would be a chance to leak a
  company's money.
- **Password only, or a code by email.** Easier on the first day. A stolen
  password or mailbox would then switch modules for every company.
- **Passkeys.** Stronger against fake sign-in pages. They are tied to the host
  name, which is not final, and a lost device is harder to replace. They can be
  added beside the code later.
- **Stay on the command line.** No new surface to protect. But only someone with
  server access can answer "what does this company have", and every change
  appears under one shared name.

## Consequences

- One migration adds the role, its grants and row rules, and the `platform`
  schema. It rewrites no row, and the version before it keeps running on the
  migrated database.
- The migration creates the role without a password. The deploy sets it after
  migrating, as it does for `routiq_app`, writes the Console's own environment
  file, and runs one more process and one more web app on the server.
- The company app's server still holds the owner credential, as it does today. The
  `platform` schema is closed to the role that serves companies, not to that
  process.
- Reading more about a company costs a migration and a change to this record.
  That is intended.
- A person who loses their phone waits for someone with server access.
- Anyone who knows a username can keep that account locked, 15 minutes at a time.
  Someone who also has the password can close it. The command line keeps working
  meanwhile.
- Password guessing is slowed to about 480 tries a day per account, not stopped. A
  password found that way still opens nothing without the code.
- Module changes a company's own administrator made, before the command became
  ours alone (#362), are that company's history. The Console shows the current
  state but not those changes.
