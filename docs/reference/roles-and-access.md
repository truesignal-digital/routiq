# Roles and access

The training source for who may do what in ROUTIQ. Decisions:
[ADR-0009](../adr/0009-six-fixed-roles-named-by-the-team.md) (roles) and
[ADR-0010](../adr/0010-one-person-list-with-optional-app-access.md) (people
and app access). Status 2026-10: **the six roles are built** (role codes, command permissions,
app-access rules, migration), and so are **the default approval chain**
(migration 0037; every `approve-*` / `reject-*` command refuses the member who
made the record) and **the money read gates** (`MONEY_READ_SCOPE` in
`packages/contracts/src/roles.ts`). Still to build: the Personnel list
(ADR-0010). The "Built today" column in the migration table is the role each
person held before.

## The six roles

| Role (fr) | Role (en) | Who it is for | Branches |
|---|---|---|---|
| **Direction** | Director | Owner, DG, stakeholder. Sees everything, approves anything, runs settings and access. | Always all |
| **Administrateur** | Administrator | Runs daily operations of their branches: vehicles, trips, work orders, people. Changes the company settings with Direction (ADR-0013). In the org chart: the Chef d'agence. | Listed branches or all, usually one |
| **Finance** | Finance | Validates money entries, keeps the books and documents, pays suppliers (planned). | Listed branches or all, usually all |
| **Caissier** | Cashier | Records money in and out at the counter, with receipts. Approves nothing. | Listed branches or all |
| **Technicien** | Technician | Workshop: problems, work orders, parts and labour, readings. No books. | Listed branches or all |
| **Chauffeur** | Driver | Trips, fuel and expenses, readings, reports problems. Sees own records. | Listed branches or all |

Every role but Direction is given either a list of branches or **All**. All
also covers branches added later. Direction always covers all branches,
whatever its access says.

## People and app access

- **Personnel** is the one list of people: drivers, mechanics, hostesses,
  convoyeurs, managers.
- **App access** is optional. It gives a person a role, branches and a login
  (username + PIN). A PIN someone else set (the vendor at provisioning, an
  Administrator adding or resetting it) is replaced by the person at their
  next sign-in, before anything else opens; anyone may change their own PIN
  from My settings (`change-my-pin`). Wrong PINs typed there count with
  wrong sign-ins: every fifth in a row locks sign-in for 15 minutes, then
  1 hour, 6 hours, and 24 hours from then on. Waiting does not start the count
  again; the right PIN or a PIN reset does.
- **A phone the person has signed in on before** keeps its own count, so wrong
  PINs typed elsewhere against their username do not lock it. Every other
  device shares one count for that username, and one for the company: 30 wrong
  sign-ins in an hour make all new devices wait until the hour is over.
- **Fonction** (what they do: Chauffeur, Mécanicien, Hôtesse…) is not **Rôle**
  (what they may do in the app).
- **Chauffeur attitré** is the regular driver of a vehicle. It is optional and
  needs no login.
- Removing access keeps the person and their history.

## Feature map

- **✓** does it in their branches. Direction's ✓ covers all branches.
- **S** submits it, and it may go to review under the approval bands.
- **A** approves or rejects. The default chain: a work order up to
  100 000 XAF of expected cost needs no approval, above that → Administrateur
  or Direction (2026-12-24; Direction's own never waits);
  money → Finance up to 1 000 000 XAF, above that → Direction (owner,
  2026-10-05). Anyone's entry up to the recording band (100 000 XAF) posts
  without review, Finance's and the Administrateur's included; above it, it
  waits. Finance decides the ones above it up to 1 000 000 XAF; Direction
  decides above 1 000 000 XAF and may decide anything. No one decides their
  own entry, so a Finance member's own entry goes to Direction (or another
  Finance member). Only Direction's own entries post at any amount (#412).
  These amounts are tenant data: Direction or an Administrator moves them in
  Company settings (ADR-0013, #711). When a band moves, everyone else whose
  own entries it moves sees a notice in the app on their next screen, naming
  who changed the rules and with their new chain, until they dismiss it. The amount field of the expense and revenue forms states the
  rule too (#422).
- **V** view only. **Own** only their own records. **—** no access. For
  trips, a driver's own trips are the ones they recorded, are planned to
  drive, or are on as driver (ADR-0012). Drivers see a trip's price only
  when the company turns on "Show trip price to drivers".
- **Planned** rows are not built yet. The roles are fixed now so training does
  not change when they ship.

| Area | Feature | Direction | Administrateur | Finance | Caissier | Technicien | Chauffeur |
|---|---|---|---|---|---|---|---|
| Home | Home dashboard | ✓ | ✓ | ✓ money view | ✓ cash view | ✓ work queue | ✓ own trips |
| Home | Arrange my own Dashboard: move, add and remove its cards (#883); each person changes only their own | ✓ | ✓ | ✓ | — | — | — |
| Home | My own dashboards: build, drag, save, remove (#770); each person sees only their own | ✓ | ✓ | ✓ | — | — | — |
| Home | Reports page *(planned)* | ✓ | ✓ | ✓ money reports | — | — | — |
| Vehicles | See vehicles and the vehicle workspace | ✓ | ✓ | ✓ | V | V | V |
| Vehicles | Register and commission a vehicle | ✓ | ✓ | — | — | — | — |
| Vehicles | Transfer a vehicle to another branch | A | S | A | — | — | — |
| Vehicles | Set the assigned driver (Chauffeur attitré) | ✓ | ✓ | — | — | — | — |
| Vehicles | Record a meter reading | ✓ | ✓ | — | — | ✓ | ✓ |
| Vehicles | Write a note | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Vehicles | Mark a note from Direction as seen (it waits in the vehicle's To-do until then; never its author) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Vehicles | Location (reported, not GPS) *(planned)* | V | ✓ | — | — | — | ✓ |
| Maintenance | Report a problem | ✓ | ✓ | — | — | ✓ | ✓ |
| Maintenance | Mark a reported problem safety-critical (grounds the vehicle) | ✓ | ✓ | — | — | ✓ | ✓ |
| Maintenance | Take the safety-critical mark off a problem (never releases the vehicle) | ✓ | ✓ | — | — | — | — |
| Maintenance | Create and run a work order (above the work-order limit it waits for approval) | ✓ | S | — | — | S | — |
| Maintenance | Add parts and labour to a work order | ✓ | ✓ | — | — | S | — |
| Maintenance | Approve a work order and its completion | A | A | — | — | — | — |
| Maintenance | Say who is on a problem: take it, take it over, let it go (reserves nothing) | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Say a finished repair did not fix the vehicle, with a photo if there is one (a driver: only a vehicle assigned to them or on their trip now) | ✓ | ✓ | — | — | — | ✓ own |
| Maintenance | Resolve or dismiss a problem | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Release a vehicle to service | ✓ | ✓ | — | — | — | — |
| Maintenance | Stock: create a part (also from the part picker, without leaving the form) | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Stock: edit or deactivate a part (name, unit, category, minimum) | ✓ | ✓ | — | — | — | — |
| Maintenance | Stock: receive parts into the store with the supplier invoice (the parts are in the store at once; the invoice is an expense in Money that waits for approval above the record-expense band) | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Stock: cancel a receipt (takes the parts back out at the receipt's own value and cancels its invoice; at most once) | ✓ | ✓ | — | — | — | — |
| Maintenance | Stock: record opening stock (parts already on the shelf at go-live, with a unit price; the store value and the cost of parts later issued are right from day one; nothing is written in Money, because the parts were paid for before ROUTIQ; cancelled like a receipt) | ✓ | ✓ | — | — | — | — |
| Maintenance | Stock: see a part's receipts and open one | V | V | V | — | V | — |
| Maintenance | Stock: take parts out of the store to a work order in progress or straight to a vehicle (French "Sortir des articles"; above the balance it warns, saves and flags the movement; the cost goes on the vehicle at the store's average price) | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Stock: return parts of one issue to the store (at most what is still out; the vehicle's cost goes down by the same share) | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Stock: see what was taken out of the store, in a part's history and on a work order (the Technicien sees counts, not cost) | V | V | V | — | V | — |
| Maintenance | Stock: see what the store is worth: the Overview's store value, and average price and value per part with the total (owner-accepted Proposed 2, #760) | V | V | V | — | — | — |
| Maintenance | Stock: see quantities on hand per part, the parts below zero, and every movement of the store (the Technicien sees counts, not cost) | V | V | V | — | V | — |
| Maintenance | Stock: see the open counts, purchase orders and transfers with who acts next (each reader sees the kinds they may read; the list says which it covers) | V | V | V | — | V | — |
| Maintenance | Stock: ask for a transfer between two stores, one of them in a branch the person works in; the form shows how many of the chosen item the sending store can give, a quantity and never a price, even when that store is in another branch (owner, 2026-12-22) | ✓ | ✓ | — | — | ✓ | — |
| Maintenance | Stock: count a part (the system quantity at the time is kept beside it; a count that differs needs a reason and waits, and the balance does not change until it is approved; a count equal to the system is recorded as checked) | — | ✓ | — | — | ✓ | — |
| Maintenance | Stock: approve or reject a count (an approval sets the store to the count at the average price; #843, owner 2026-12-17: a count the store has moved past since it was made, even by moves that net to zero, is refused, to be rejected and counted again; the counter never decides their own count; Direction decides only an Administrateur's own count, so an Administrateur's count is approved by another Administrateur or by Direction, #759) | A | A | — | — | — | — |
| Maintenance | Stock: see the counts (waiting and decided) and a part's approved counts with reason, counter and approver | V | V | — | — | V | — |
| Trips | Record a trip (sheets, legs, crew) | ✓ | ✓ | — | — | — | S own |
| Trips | Close a trip | ✓ | ✓ | — | — | — | ✓ own |
| Trips | Reopen a closed trip | ✓ | ✓ | — | — | — | — |
| Trips | Swap the vehicle on a trip | ✓ | ✓ | — | — | — | ✓ own |
| Trips | Start, pause and end a trip on the phone *(planned)* | ✓ | ✓ | — | — | — | ✓ own |
| Trips | Book, assign, move, edit or cancel a planned trip *(planned, ADR-0012)* | ✓ | ✓ | — | — | — | — |
| Trips | Start a planned trip *(planned, ADR-0012)* | ✓ | ✓ | — | — | — | ✓ own |
| Trips | Record a delivery *(planned, ADR-0012)* | ✓ | ✓ | — | — | — | ✓ own |
| Trips | Schedule calendar *(planned)* | ✓ | ✓ | V | — | V | V own |
| Trips | Driver page and performance *(planned)* | ✓ | ✓ | — | — | — | V own |
| Money | Record an expense (fuel, tolls, parts) | ✓ | ✓ | ✓ not on work orders | ✓ not on work orders | S on work orders | S not on work orders |
| Money | Record revenue (never on a work order) | ✓ | ✓ | ✓ | ✓ | — | — |
| Money | Attach a receipt or photo | ✓ | ✓ | ✓ | ✓ | ✓ own | ✓ own |
| Money | Approve or reject an entry | A | — | A | — | — | — |
| Money | Reverse a posted entry | ✓ | — | ✓ | — | — | — |
| Money | See entries and the ledger | ✓ | ✓ | ✓ | V branch entries | V work-order costs | V own expenses |
| Money | Lock a period (the whole company's month; open question below) | ✓ | — | ✓ | — | — | — |
| Money | Reopen a locked period | ✓ | — | — | — | — | — |
| Money | Say who paid for a repair, when recording its cost (ADR-0019) | ✓ | ✓ | — | — | ✓ | — |
| Money | See what is still to give, take back or pay | ✓ | ✓ | ✓ | V branch | V own, on the repair | — |
| Money | Record a payment, never to or from oneself | ✓ | — | ✓ | ✓ cash and mobile money | — | — |
| Money | Cancel a payment, never one to or from oneself | ✓ | — | ✓ | — | — | — |
| Money | Pay suppliers for purchase orders, in instalments, with receipts *(planned; repairs built, above)* | A | V | ✓ | ✓ cash | — | — |
| Money | See the suppliers list and pick a supplier on an expense (ADR-0016) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Money | Add a supplier, from the list or the expense form's picker | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Money | Rename, re-kind or deactivate a supplier | ✓ | ✓ | ✓ | — | — | — |
| Money | Spend per supplier for a month (same money scope as the entries) | ✓ | ✓ | ✓ | V branch entries | — | V own expenses |
| Money | Customers, bills and what they owe *(planned, transport companies, ADR-0014)* | ✓ | ✓ | ✓ | ✓ record payments | — | — |
| Documents | Add or renew a vehicle document | ✓ | ✓ | ✓ | — | — | — |
| Documents | See documents and expiry | ✓ | ✓ | ✓ | — | V | V |
| People | See Personnel | ✓ | ✓ | V | — | — | — |
| People | Add a person (driver, hostess, mechanic…) | ✓ | ✓ | — | — | — | — |
| People | Give, change or remove app access; reset PIN | ✓ every role but Direction | ✓ Chauffeur, Technicien, Caissier only | — | — | — | — |
| People | Change my own PIN (My settings; required at first sign-in and after a reset) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| People | Link a person to their login, change or unlink it (#569) | ✓ every role but Direction | ✓ Chauffeur, Technicien, Caissier only, people of their branches | — | — | — | — |
| Settings | Branches, categories | ✓ | — | — | — | — | — |
| Settings | Company settings: approval thresholds; the company's rule, whatever the Administrator's branches (ADR-0013, #711) | ✓ | ✓ | — | — | — | — |
| Settings | Modules and template presets | vendor only (ADR-0005, confirmed 2026-10-08; `pnpm --filter @routiq/api entitlement`, #362) | — | — | — | — | — |
| Any | Approve something you submitted | — | — | — | — | — | — |

## Migration from the built roles

A plain map that promotes nobody (owner, 2026-10-04). Nobody becomes Direction automatically.

| Built today | Becomes | What changes for that person |
|---|---|---|
| ADMIN | ADMIN | Loses settings and approval of money entries. Direction is given by hand afterwards (new workspaces: the first account is DIRECTOR). |
| OPS_MANAGER | ADMIN | Gains approving work orders, adding people and access for field roles. |
| FIELD_SUBMITTER | DRIVER | Sees own records only (today: whole ledger). Can no longer renew documents or resolve problems. |
| MAINTENANCE | TECHNICIAN | Same work. Parts and labour stay limited to work orders. |
| FINANCE_APPROVER | FINANCE | Gains adding and renewing documents. Stops approving work orders (the Administrateur does). |
| EXECUTIVE_VIEWER | ADMIN | Gains daily operations of their branches. Direction is given by hand if the person needs it. |
| — | CASHIER | New role. |

## Open for the pilot team

- **Wording to confirm before training:** Convoyeur and Chef d'atelier. Research found no Cameroonian transport posting that uses them.
- **Who approves work orders:** does the Administrateur approve work orders
  alone, or does Finance also sign costs above a band? The default above
  follows the team's use-case document (Admin validates, Finance pays).
- **Decided 2026-10-08: who turns modules on and off?** The vendor only,
  per ADR-0005: modules and template presets are entitlements the vendor
  grants. The owner confirmed this on 2026-10-08. #362 enforces it: every
  tenant role, Direction included, is refused, and the vendor changes them
  with `pnpm --filter @routiq/api entitlement`.
- **Open question: may a Finance member limited to some branches lock the
  month for the whole company?** A month is one per company, not per branch,
  so a lock stops posting into that month in every branch. Today any Finance
  member may lock it, whatever their branches. Owner to decide whether that
  is intended, or whether locking needs all branches (or Direction).
