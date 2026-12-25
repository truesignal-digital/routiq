# One party list, with supplier and customer roles

A **Party** is a company or an individual outside the fleet's own staff that
the fleet pays or that pays the fleet: a garage, a fuel station, a parts
seller, a customer. Parties live in one table, `parties`, in core. A party
takes **roles**: it is a **Supplier** when the fleet pays it, a **Customer**
when it pays the fleet, or both. (Decided 2026-12-14 for #374 and #754: the
owner approved it on the decision card in the project thread.)

Today the payee is free text: `financial_entries.counterparty_name`, fed by
`record-expense` and the fuel form, and trips carry `customerName`. ADR-0010
kept companies out of the people list and promised "a Suppliers list later";
ADR-0014 made that list first in the build order, built with Stock.
`ARCHITECTURE.md` §3 already names Party (customer, vendor, supplier) as one
concept, never conflated with Person.

## Decision

- **One table, roles as columns.** `parties` holds the identity every role
  shares: `display_name`, a `normalized_name` (trimmed, lower-case, single
  spaces) for search and duplicate checks, `party_type` (`COMPANY` or
  `INDIVIDUAL`), `phone`, `active`, `row_version` and provenance. A role is a
  set of columns on the same row: the supplier role is `supplier_kind`, non-null
  exactly when the party is a supplier. It holds the code of one of the
  company's own supplier types (a category of kind `SUPPLIER_TYPE`, #888); every
  company starts with `GARAGE`, `FUEL_STATION`, `PARTS_SELLER` and `OTHER`. The customer role arrives with CUSTOMERS (#101) as its
  own columns (a flag and its account fields) by a later migration.
- **Tenant keys.** `workspace_id` on the row, primary key `(id)` with a unique
  `(workspace_id, id)`, and every reference is a composite foreign key
  `(workspace_id, party_id)`, so a cross-tenant reference cannot be written.
  Parties are workspace-wide, like categories: no branch. A garage in Douala
  serves every branch that sends a truck there.
- **Duplicates are refused, not merged.** Two active parties may not share a
  `normalized_name` (`PARTY_NAME_TAKEN`). Two real garages with the same name
  are told apart by the name the team gives them ("Garage Central Bonabéri").
  There is no merge in this ADR; a wrong duplicate is renamed or deactivated.
- **Supplier types grow by use.** Whoever may add a supplier may add a type in
  the same command (`register-supplier` v2, `update-supplier` v2), which writes
  the category and its own audit event. A label the company already has, in
  either language and whatever its case or accents, is that type, never a second
  one. Nothing sums money by type, so a stray one costs a word in a list, and
  Direction retires it in Company settings.
- **Contacts.** A supplier carries one phone and, all optional (#888), the
  person to ask for, an email, an address, a town and a note on where to find
  it: many garages have no street address. Named contact people at a customer
  account (the fleet manager, the accountant) are CUSTOMERS' and arrive with
  #101 as their own table keyed `(workspace_id, party_id)`; they are never
  Persons (ADR-0010).
- **Lifecycle.** A party is created by a command, renamed or re-kinded by a
  command with `expectedVersion`, and deactivated, never deleted. A deactivated
  party leaves the pickers and keeps its history and its report rows.
- **Core owns identity; modules own their role's screens.** The Suppliers list,
  its commands and the supplier picker are core: every preset pays garages and
  fuel stations, and the expense form is core-adjacent (FINANCE). Customer
  screens, rates and follow-ups are CUSTOMERS' (the module boundary in
  `docs/design/consistency/README.md`). Turning CUSTOMERS off hides the
  customer role's UI and keeps its data; it never hides a supplier.
- **The CUSTOMERS module.** A new module code `CUSTOMERS`, added to
  `TOGGLEABLE_MODULE_CODES` by #101, with a manifest in `MODULE_MANIFESTS`
  that owns the customer role's commands (register and update a customer,
  rates, follow-ups), its reads, its sidebar row and its fields on the trip
  form. It depends on ACTIVITIES. Preset defaults: on for the trucking and
  passenger presets, which invoice customers; off for an internal fleet, which
  has no customers to bill. Core owns the `parties` table, the supplier role
  and the identity columns; CUSTOMERS adds only its own columns and tables.
- **CUSTOMERS off.** The customer list, rates and the customer picker on the
  trip form disappear; the trip form keeps its free-text `customerName`, which
  is never removed, and every trip, entry and party row stays as it was. A
  trip that named a customer by id keeps showing that customer's name, read
  from the party row. Turning the module back on shows the same data.
- **Spend per supplier is a FINANCE read.** It sums posted expense entries that
  name the supplier, signed, so reversals subtract, inside the caller's money
  scope (`readableEntrySql`), exactly as the ledger does.

## Migration from free text

Nothing is matched by guessing. Equal names do not mean the same party: two
entries reading "Total" may be two stations. So:

- Existing entries keep `counterparty_name` as typed, with `party_id` null, and
  show the typed text as they do today.
- A new entry that picks a supplier stores `party_id` and also writes the
  supplier's name at that moment into `counterparty_name`, so every screen and
  export that reads the text keeps working and a later rename does not rewrite
  what the entry said.
- `record-expense` v2 adds the optional `supplierId`; v1 stays registered,
  frozen, for queued envelopes and older clients. Revenue keeps its free text
  until CUSTOMERS adds a customer reference in its own version.
- A supplier report counts only entries that name the supplier by id. Entries
  with typed text only are listed under "Not linked to a supplier", so the
  report's total still equals the ledger's expense total for the period.

## Alternatives

- **Separate `suppliers` and `customers` tables.** Simpler first migration, but
  a company that is both (a garage that also hires a truck from the fleet) would
  exist twice, with two phone numbers to keep in step, and every future
  receivable/payable view would union the two. `ARCHITECTURE.md` already names
  one Party.
- **A `party_roles` join table.** General, but each role carries its own fields
  (supplier kind now; customer account fields later), so a role row would need
  its own typed columns anyway. Role columns on `parties` keep one row per
  party, readable in one select, with a check constraint per role.
- **Resolve-by-name like places.** Places grow by use because nothing sums
  money by place. Spend per supplier sums money, so a typo must not silently
  split one supplier's spend across two rows (the same reasoning as persons).

## Consequences

- Migration adds `parties` and `financial_entries.party_id` (nullable,
  composite FK), with grants to `routiq_app`, and approval-rule rows for the new
  commands in existing workspaces.
- Commands: `register-supplier` v1 (the expense-recording roles, so the picker
  can create one without leaving the form), `update-supplier` v1 (Direction,
  Administrateur, Finance), `record-expense` v2.
- Reads: `GET /v1/suppliers` (core, every role that records expenses) and
  `GET /v1/finance/supplier-spend` (FINANCE, the money roles and scope).
- Stock receipts (#32) pick the supplier from the same list when the Stock spec
  lands. Supplier payments and balances stay with #99.
- Tests the supplier slice (#754) adds: cross-tenant reference refused by the
  composite FK; duplicate name refused; v1 envelopes still accepted; report
  total equals the sum of its rows and of the ledger, reversals subtracting; a
  driver sees only their own expenses in the report; FINANCE off refuses the
  report and keeps the supplier list.
- Tests the customer slices add:
  - #101 (customer list and record): a customer of another workspace cannot
    be read or named on a trip (isolation, composite FK); only the roles the
    roles-and-access reference gives may register or edit a customer
    (role matrix); the migration adds the customer columns without touching
    existing supplier rows (migration test, own database); `create-activity`
    and `plan-trip` keep accepting the free-text `customerName` in their
    shipped versions, and the version that adds `customerId` is a new one
    (contract snapshots); CUSTOMERS off returns `MODULE_DISABLED` on its
    reads and commands while trips keep their free text (module-off test).
  - #376 and #378 (rates and follow-ups): the same isolation, role and
    module-off tests for their tables, and that a rate never rewrites a
    recorded trip's price.
- Out of scope here and in the customer slices: ticketing passengers (they
  wait for Ticketing), a sales pipeline or CRM beyond follow-ups, supplier
  payments and balances (#99), and merging duplicates.
