# The Console reads a company's setup, never its business

Our team needs one place that lists every company on ROUTIQ and switches its
modules on or off. Today that is a command run on the server
(`apps/api/scripts/entitlement.ts`). This record defines the **Console**: a
separate web app for our own staff, what it may read and change, and how staff
sign in. It extends [ADR-0005](0005-module-entitlements-are-platform-scope.md),
which left module changes to the command line, and amends
[ADR-0006](0006-writes-outside-the-command-pipeline.md) for staff sign-in.
(Owner decisions 2026-10-08 and 2026-12-25. Nothing here is built until the
owner approves this record, #360.)

One rule decides the rest: access to the Console never brings access to a
company's trips, money or customers.

## Decision

**A separate app, server process and database role**

- The Console is its own web app (`apps/console`) on its own host. The host name
  comes from the environment and the Console works under any name. No screen of
  the company app links to it or contains it.
- Its server is a second process from the same codebase and image, with its own
  routes. It holds one database credential, for the role `routiq_console`. It
  never receives the owner credential the command line uses, and the company
  app's server never receives the Console's.
- `routiq_console` is no superuser, does not bypass row rules, and is granted
  only what the table below lists. PostgreSQL refuses everything else, so a
  mistake in a Console route cannot show a trip.
- Its row rules are **restrictive**. The existing `tenant_isolation` rule applies
  to every role, so with ordinary rules a Console query that set
  `app.workspace_id` would read that company's own receipts and history.
- Each Console read declares what it returns, as `defineRead` does for the
  company app, and the server refuses to start with an undeclared route.

**What it reads and writes**

| Data | Console |
|---|---|
| Company name, code, type (enabled presets), creation date | Reads |
| Branches: name, code, active or not | Reads |
| Module Entitlements | Reads; changes through `enable-module` and `disable-module` |
| Our own module and preset changes: who, when, why | Reads; a module change adds its receipt and history row |
| Our staff's names | Reads |
| What provisioning recorded | No: it holds the first account's name and username |
| Vehicles, trips, money, people, customers, suppliers, stock, documents, notes, the company's own history | No |
| Counts, totals or last-activity dates taken from any of those | No |

- A new column or table for the Console changes this table first. Health figures
  (#370) need their own rows here, listed one by one, before anything is granted.
- Module changes are the only business writes. They use the platform commands the
  command line already uses, with the same receipts, history and dependency
  refusals. Provisioning, a company's type and `appoint-director` stay on the
  command line. The Console offers no switch for Vehicles.
- **Every switch needs a reason.** `enable-module` and `disable-module` gain a v3
  that requires one; v2 keeps working. The reason is saved in the company's own
  history, so the form says the company may read it. The company sees that ROUTIQ
  made the change and when, never which of us did.
- The Console shows no price and no plan. Invoicing is by hand.

**How staff sign in**

- One named account per person, tied to that person's `VENDOR_OPERATOR`
  principal. Company accounts are refused, and a staff account opens nothing in
  the company app.
- A password of at least 12 characters, then a six-digit code from an
  authenticator app. The server creates no session until it has checked both.
  The step between them expires after 5 minutes and opens nothing.
- A code works once. Five wrong passwords or codes lock the account for 15
  minutes, as PINs do.
- A session ends after 8 hours, at sign-out, or when the account is disabled or
  reset. The server checks it on every request. Its cookie is HttpOnly, Secure,
  SameSite=Strict and bound to the Console's host. The two apps may share a
  parent domain, so each write also checks the request's `Origin`.
- Accounts are created, reset and disabled on the server's command line, which
  prints a one-use setup link valid for 24 hours. The person chooses their own
  password and scans their own code. A lost phone takes the same route. There is
  no recovery screen and no shared account.
- The authenticator secret is stored encrypted, with a key from the environment.
- Accounts, sessions and an append-only log of sign-in events live in a schema of
  their own, `platform`, which the company app's role cannot use. They cannot be
  commands: a receipt belongs to a company, and these belong to none.
- The command line gets a fixed identity of its own. Today it takes the first
  `VENDOR_OPERATOR` it finds, so with named accounts it could sign a change with
  a colleague's name.

**Support access is a separate thing, not built (#372)**

- To help inside a company we need that company's consent. Its Director grants
  it in the company app, to one named person, for at most 24 hours, and can end
  it at any moment. Only a Director sees the whole company, so nobody else can
  consent for all of it.
- It is read-only, and each use is recorded both in the company's history and in
  ours. It will use its own path and role. `routiq_console` never gains it.

**On a company's own server** the Console is not installed. We set modules from
the command line at delivery, and `routiq_console` has no password there, so
nobody can sign in with it.

## Tests that hold this

| Test | Proves | Issue |
|---|---|---|
| `apps/api/src/db/console-grants.test.ts` | `routiq_console` is refused on every table and column not listed above, including new ones, and with `app.workspace_id` set | #364 |
| `apps/api/src/auth/operator-login.test.ts` | A company account is refused; a password alone opens nothing; a code cannot be reused; five wrong tries lock; expired, signed-out and disabled sessions are refused | #364 |
| `apps/console/src/auth/operator-session.test.tsx` | No Console page renders without a full session | #364 |
| `apps/api/src/console/read-gates.test.ts` | An undeclared route stops the server; no response carries a field outside the table | #366 |
| `apps/api/src/commands/module-toggle.test.ts` | v3 refuses a switch without a reason; v2 still works; a Console session can run no other command; a switch changes one company only | #366 |
| Named when it is built | Support access expires, can be ended, cannot write, and is recorded on both sides | #372 |

## Alternatives

- **An admin page inside the company app.** One app fewer. But one sign-in and
  one server would then reach every company, and a mistake in a permission check
  would show our tools to a customer.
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
- The deploy sets the role's password from the environment, as it does for
  `routiq_app`, and runs one more process and one more web app on the server.
- Reading more about a company costs a migration and a change to this record.
  That is intended.
- A person who loses their phone waits for someone with server access.
- Module changes made before 9 October 2026, when a company's administrator could
  still make them, are the company's own history. The Console shows the current state
  but not those changes.
