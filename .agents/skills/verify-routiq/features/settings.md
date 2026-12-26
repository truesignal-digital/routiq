# Settings

Direction manages branches; Direction and administrators manage users (logins with a role and branch scope; an administrator only drivers, technicians and cashiers in their branches); Direction and administrators manage people (drivers and crew, with or without a login). The company app has no modules screen; our own Console has one (`flow:console-companies`). Modules and template presets are vendor-only (ADR-0005): no tenant role can change them, and a tenant session sending `enable-module`, `disable-module` or `set-template-preset` gets 403 `COMMAND_SCOPE_FORBIDDEN`.

## Sub-features

- `set-branches` lists branches and creates, edits (name, time zone), deactivates or reactivates one. The code is fixed (`docs/design/consistency/codes.md`).
- `set-users` lists users with role and branch scope, adds a user with a PIN, edits a name, role and branches, resets a PIN, deactivates.
- `set-people` lists people, adds a person ("Ajouter une personne") and edits one.
- `set-modules` has no UI. Switch a module or preset on slot N as the vendor, with the slot's Postgres (port 24000+10N) and its `commandPayloadHmacKey` from `.verify/slots/N/state.json`: `DATABASE_URL=postgresql://routiq_app:routiq_app@127.0.0.1:<pg>/routiq_dev AUTH_DATABASE_URL=postgresql://routiq:routiq@127.0.0.1:<pg>/routiq_dev COMMAND_PAYLOAD_HMAC_KEY=<key> pnpm --filter @routiq/api entitlement --workspace transports-ngwa --disable-module FINANCE --reason "test"` (also `--enable-module` with a reason, and `--enable-preset`, `--disable-preset` without one). `pnpm verify up --reseed` puts the seed's modules and presets back. A module another one requires (`requires` in `MODULE_MANIFESTS`) is refused off while that one is on, and the dependent is refused on while it is off: `--disable-module ACTIVITIES` with Scheduling on fails `409 MODULE_STILL_REQUIRED`, `--enable-module SCHEDULING` with Trips off fails `409 MODULE_DEPENDENCY_DISABLED`. Vehicles is always on: `--disable-module ASSETS` fails `409 MODULE_ALWAYS_ON`. With a module off, a direct link to one of its pages shows "This module is not enabled for your company." and reads nothing (`flow:maintenance-off`; any set of modules: `flow:modules-off`).

## How to get to it (user POV)

- The More page is gone (#316; `/more` redirects to Home). The pages keep their paths and are rows of the sidebar's Company group (#312):
- Sidebar → "Paramètres de l'entreprise" / "Company settings" → the "Agences" / "Branches" tab (`/more/company?tab=branches`, DIRECTOR). `/more/branches` redirects there.
- Sidebar → "Personnel" / "People" (`/more/people`), two tabs: "Équipe" / "Staff" (`/more/people/staff`, DIRECTOR, ADMIN and FINANCE, needs the trips module) and "Accès à l'application" / "App access" (`/more/people/access`, DIRECTOR and ADMIN, always on). A role with one tab sees no tab bar. `/more/persons` and `/more/users` redirect.

## Driving it with pnpm verify

Preconditions:

- Fresh seed: branches BAF, DLA, YDE; eight users, one or more per role; driver Jean Ngwa (DRV001). Settings (branches) are Direction's: use `--role director`. App access is open to `admin` for drivers, technicians and cashiers in their branches.

- **All three screens.** Run `pnpm verify drive flow:settings --role director --lang en`. It opens the Branches tab of Company settings and "People" from its Company row, then the App access tab, and screenshots each. Cross-checks: every code from `GET /v1/branches` is a cell on the page; `GET /v1/members` returns 7 members; `GET /v1/persons` answers 200.
- **Create a branch.** In a DriveScript on `/more/company?tab=branches`: "New branch" → fill "Nom"/"Name", "Code", check "Fuseau horaire"/"Time zone" → "Créer"/"Create". Read back with `pnpm verify api GET /v1/branches --role admin`. Mutates.
- **Edit a user.** On `/more/people/access`: the user's row "Actions" → "Edit user" → change the name, role or branches; the band under the form says what will change → "Save user". Read back with `GET /v1/members`. Mutates.
- **Non-admin.** `pnpm verify drive /more/people/access --role finance` shows "Votre rôle ne permet pas cette action."; that role's People row opens the staff with no tab bar, and it has no Company settings row.
- **Proof.** `01-company-settings.png`, `02-branches.png`, `03-people.png`, `04-app-access.png` and the cross-check lines.

## Gotchas

- A person on Staff may have no login. Their job (Fonction) is what they do on the ground; the role that opens pages is on App access.
- The role select shows translated labels, not the role codes; read codes from `GET /v1/members`.
- The create-branch recipe is not yet driven by a committed flow. Write one in `tools/verify/flows/` the first time you need them, and fix the labels here if they drifted.
