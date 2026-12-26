# ROUTIQ

Vehicle-centered fleet operations and spending traceability for companies operating vehicles, including internal service fleets and transport operators. An internal fleet supports the company's work without necessarily earning revenue per trip.

## Language

**Asset-Operating Business**:
A business operating vehicles or other expensive assets to deliver its own work or transport services; the assets consume costs but need not generate directly attributed revenue.
_Avoid_: "any business", "client vertical"

**Internal Fleet**:
Vehicles operated to support a company's own work, rather than requiring fares or freight revenue for each activity.
_Avoid_: unprofitable transport fleet, passenger preset

**Vehicle Workspace**:
The vehicle-centered view of its identity, records, money, documents and history, with the actions the reader is authorized to perform.
_Avoid_: separate ledger, new vehicle database

**Home Branch**:
The branch administratively responsible for a vehicle; not its physical location and not automatic authority for a visiting branch.
_Avoid_: current location, GPS location

**Assigned Driver** (fr: **Chauffeur attitré**):
The Person who regularly drives a vehicle; optional, must have the Chauffeur Fonction, needs no App Access. Replaces Custodian (ADR-0010). Accountability for a vehicle comes from its Home Branch's Administrateur, not from this field.
The UI says Assigned driver / Chauffeur attitré on every screen; until the ADR-0010 migration the code still calls it custodian (`custodian_membership_id`, `CUSTODIAN_INELIGIBLE`, the `change-custodian` action) (#91).
_Avoid_: custodian, owner, responsable

**Person** (fr: **Personne**):
Someone who works for the company and appears in its records — driver, mechanic, hostess, convoyeur, manager. Listed in Personnel; may or may not have App Access.
_Avoid_: user, member, contact, staff record

**App Access** (fr: **Accès à l'application**):
The login, Role and Branch Scope that let one Person use ROUTIQ. Belongs to exactly one Person; removing it keeps the Person and all history. Stored as a membership.
_Avoid_: user account, member (in UI), second person

**Role** (fr: **Rôle**):
One of six fixed, code-defined sets of permissions a Person's App Access carries: Direction, Administrateur, Finance, Caissier, Technicien, Chauffeur (ADR-0009). Never tenant data; never encodes branches.
_Avoid_: profile, permission set, job title, chef d'agence as a role name (the Chef d'agence of the org chart holds the Administrateur role)

**Fonction**:
What a Person does on the ground — Chauffeur, Mécanicien, Hôtesse, Convoyeur, Caissier, Autre. Decides who may crew a trip or drive a vehicle; grants nothing in the app.
_Avoid_: role, job title (titles like DG or Chef de parc are free text)

**Principal**:
The internal identity that signs commands — a human's, an AI agent's or an integration's. Never shown in the UI.
_Avoid_: user, person

**Availability**:
Whether a vehicle may take on work, read from its availability intervals: **Off the road** while one is open, available otherwise. Not assessed when the maintenance module is off. Distinct from lifecycle and physical location.
_Avoid_: lifecycle status, absence of recorded problems, absence of work orders

**Can drive**:
A vehicle in service and not **Off the road** (in service alone while the maintenance module is off). Counted out of the fleet not disposed (not sold, retired or written off), in the caller's branch scope. The Dashboard and the Trucks Overview show this one count.
_Avoid_: available (alone), active

**Off the road** (fr: **À l'arrêt**; in code `GROUNDED`):
A vehicle with an open availability interval. A problem that makes it not safe to drive opens one the moment it is reported; only putting it back on the road closes it. Resolving the problem or completing the work does not.
_Avoid_: grounded, immobilisé, out of service (a lifecycle word), broken down, unavailable flag

**Put back on the road** (fr: **Remettre en route**; command `release-asset-to-service`):
A manager's decision that a vehicle **Off the road** can drive again. The Director or an Administrator makes it, never whoever declared the repair finished.
_Avoid_: release, release to service, return to service

**Known Km** (fr: **Km connus**):
The km a vehicle covered in a period, counted from any odometer reading taken on it, whatever recorded it (a trip, a fuel entry, a repair, a problem report or a reading on its own): the latest reading at or before the period's end less the latest one before its start (or the first one inside it when there is none before). Superseded readings never count. With fewer than two readings, the km of the closed trips it carried whose arrival falls in the period (the day the truck arrived, not the day someone pressed Close), each from its legs, else from the odometer readings taken on it; never the two added, so the same distance is never counted twice. A reading lower than the one before it, or a closed trip with no km, makes the vehicle's km **not known**: it is left out of every cost or fuel per km and of **Utilization**. A vehicle with no readings to compare and no trip drove 0 known km, and is left out the same way.
Built 2026-12-14 (#755, `VEHICLE_KM_RULE`). Readings belong to the Vehicles module, so they are recorded with Trips off.
_Avoid_: mileage, estimated km, distance (alone)

**Tank size** (fr: **Réservoir**):
What a vehicle's fuel tank holds, in whole litres; for a vehicle with two tanks, both together. Optional. A fuel entry with more litres than this is saved and waits for someone to check it; the tank size never blocks one.
_Avoid_: fuel capacity, volume

**Litres per 100 km** (fr: **Litres aux 100 km**):
The litres of a vehicle's fuel entries in a period over its **Known Km**. **Not known** as soon as one fuel entry of the period has no litres or still waits for approval, or the km are not known: a part is never shown as the whole.
_Avoid_: consumption (alone), fuel per km (that one is money)

**Utilization** (fr: **Utilisation**):
A vehicle's average km per day and per month, from its **Known Km**. Planned (ADR-0014); the odometer is asked on every form that touches a vehicle (fuel, problem report, opening and closing a work order) so the readings come often.
_Avoid_: on the road (the share of days on a trip), idle capacity

**Daily Status** (fr: **État du jour**):
What a vehicle did on a day, the most serious fact first: off the road, in the workshop (an approved work order), on a trip, available, or not recorded when nothing can tell. Derived on read from what keeps it off the road, work orders and trips, never stored. "On the road" is the share of recorded days on a trip.
_Avoid_: availability (the off the road / available fact alone), utilization (km, not days)

**Attention Item**:
A fact about one vehicle that needs someone's next step: an issue with no work order, work awaiting authorization or sign-off, a vehicle awaiting release, a document expired or expiring, an entry awaiting review or its paperwork. Derived on read, never stored; it names who may not take the step, not who must.
_Avoid_: task, alert, notification

**Notification** (fr: **Notification**):
One message to one person about one record: their work was refused, something waits for their approval, a document of a vehicle they follow is about to expire, or a receipt they owe is missing. The bell in the header holds them. It is stored, unlike an Attention Item, and it settles once the record moves on: it stays readable but asks for nothing.
_Avoid_: alert, reminder, message

**Evidence State**:
What stands behind a financial entry: supplied (a file is linked), payment reference (paid by mobile money or bank with a reference), not expected (the category needs no receipt) or not supplied (evidence missing). It says what is attached, never that anyone checked it.
_Avoid_: verified, receipt status

**Work order number / problem number**:
A per-workspace sequence the server gives a work order or a problem when the command creating it commits, shown with a prefix from the language ("OT-0007" / "WO-0007", "PB-0003" / "PRB-0003"). The uuid stays the key; the number never changes. A record not yet on the server shows "number pending".
_Avoid_: id fragment, reference code

**Repair** (fr: **Réparation**):
The process that puts a problem right, from the report to the road, or a service done with no problem behind it. Steps, actions and headings use this word: "Plan the repair", "Finish the repair". The problem is what is wrong; the repair is the work; the **Work order** is its paper.
_Avoid_: job, intervention, work order (for the process or its steps)

**Work order** (fr: **Ordre de travail**):
The numbered office record of one repair: one vehicle, what has to be done, the expected cost, who approved it, then what was done and what it cost. Used where people name, search, print or export the record: "Work order WO-0003" / "Ordre de travail OT-0003".
_Avoid_: repair order, job card, bon de travail

**Is on it** (fr: **S'en occupe**; the problem's taker):
The person who said they are dealing with a problem. It tells the others and reserves nothing: anyone who may repair can take over, and planning a repair takes the problem for whoever plans it.
_Avoid_: assignee, owner, assigned to

**Actual Cost (of a work order)**:
The sum of the work order's non-rejected cost lines, pending ones included and reversals netted. Derived on read once the work is declared complete, never typed. An amount typed by an old client at close is kept apart as the **declared cost**.
_Avoid_: final cost, invoiced amount, typed cost

**Cost Outcome**:
What the closer says about a repair's cost when completing its work order: the cost is in cost lines, it cost nothing, or the invoice has not arrived yet. Every close names one; there is no silent close.
_Avoid_: cost status, payment status

**Note**:
A free-text remark a person with App Access writes on a vehicle. Append-only: a correction is another note. Every Role may write one (ADR-0009).
_Avoid_: comment thread, description, edit

**Counted** (fr: **Comptée**; in code `POSTED`):
An entry that is in the figures: approved, or small enough to need nobody. Before that it is **To approve**, and no total includes it.
_Avoid_: posted, comptabilisée (in the interface)

**Correction**:
What saving "Modifier" does to approved or posted money, a meter reading or stock. One command reverses the original and records the replacement, so the original stays. Lists show the current value with a "corrigé" badge; history shows the old value struck through. A changed amount goes back for approval. Users never choose between an edit and a correction; the **Edit Level** decides (ADR-0008).
Not built yet for money (#86). Today a posted entry is corrected in two steps: **Cancel entry** with the reason "wrong details", then **Record again** with the form filled in from the cancelled entry (see **Cancellation**).
_Avoid_: edit (for approved money), reversal (in the interface), void, overwrite

**Cancellation (of an entry)**:
Taking a posted entry out of the books because it should not be there. Underneath it is a reversal: the `reverse-entry` command adds a second entry whose signed postings subtract the first, and the original's status becomes `REVERSED`. The interface says **Annuler l'écriture** / **Cancel entry**: the original reads **Annulée** / **Cancelled**, and the new row reads **Annulation de l'écriture {number}** / **Cancellation of entry {number}**. The reason is one of four: entered twice, didn't happen, wrong details (to record again), or other with the person's own words (#426). A cancellation is never cancelled; to undo one, record the entry again.
_Avoid_: reverse, extourne, contre-passation (in the interface), delete, void

**Edit Level**:
Which of four things "Modifier" does, decided by the record, never by the user (ADR-0008). **Plain edit**: descriptive details (plate, make and model, chassis, a phone number) change in place with an audit event. **Free until decided**: the author changes their own pending record in place until someone approves or rejects it. **Correction**: approved money, readings and stock. **Locked**: in a locked period, the correction posts to the open period as a late posting.
_Avoid_: edit mode, correction mode (users see one action)

**Vehicle History**:
A vehicle's timeline, read as one query over the audit trail of every record that belongs to it. A view of the trail, never a ledger or an editable log.
_Avoid_: timeline ledger, activity log table

**Recorded Vehicle Expenses**:
The signed posted expenses attributed to a vehicle across the stated cost layers, period and currency; not proof of cash paid, and not the **Cost of Ownership**.
_Avoid_: profit, savings, cost of ownership (its own term)

**Cost of Ownership**:
What a vehicle has cost since it was bought: its purchase price plus every expense recorded on it since purchase, grouped (fuel, repairs, documents, other), minus its sale price once sold. No depreciation. The card lists what it includes and from which date. Planned (ADR-0014).
_Avoid_: total cost of operation, depreciation, book value

**Party** (fr: **Tiers**):
A company or individual outside the fleet's staff that the fleet pays or that pays the fleet. One party list in core; a party takes roles, **Supplier** now and Customer with the Customers module, and may hold both. Duplicates by name are refused, never merged by guessing (ADR-0016). Not a **Person** (ADR-0010).
_Avoid_: contact, account (alone), counterparty (alone)

**Supplier** (fr: **Fournisseur**):
A **Party** in its supplier role: a garage, a fuel station, a parts seller the fleet pays. Its **type** (fr: **Type**; Garage, Fuel station, Parts seller, …) comes from a list the company extends itself while adding a supplier. Kept in one supplier list and picked on expenses, fuel entries and stock receipts instead of typed text; spend per supplier per period is its report. Entries recorded before the list keep their typed text and are never matched to a supplier by name (ADR-0016). Built for expenses and fuel (#754); stock receipts pick it once Stock lands (ADR-0014).
_Avoid_: vendor (the software vendor in this glossary), counterparty (alone)

**Part** (fr: **Article**):
A thing the workshop keeps in its store and fits on vehicles: a filter, brake pads, oil by the litre. Created explicitly, deactivated and never deleted. Valued at weighted average per part and store (`docs/specs/stock.md`).
_Avoid_: product, item (in the UI), inventory item (in the UI; the code's name)

**Store** (fr: **Magasin**):
Where parts are kept, under a branch; one "Magasin principal" per branch by default.
_Avoid_: warehouse, depot, stock location (in the UI; the code's name)

**Purchase order** (fr: **Bon de commande**):
A request to buy specified parts from one **Supplier** for a destination **Store**, with quantities and prices. One authorization can cover several deliveries and matching invoices. A maintenance work order is optional.
_Avoid_: requisition, stock receipt, work order

**Revision** (fr: **Révision**):
One version of a **Purchase order**'s lines, prices and supplier. Every change after submission is a new revision under the same number, with its own approval state; the revision in force is the latest approved one. Printed from the second revision on, as "BC-0042 rév. 2".
_Avoid_: draft, amendment, edit (of a submitted order)

**Supplier invoice** (fr: **Facture fournisseur**):
The **Supplier**'s bill against one **Purchase order**, and its one **Expense**: posted "on account" on the invoice date and unpaid until supplier payments cover it. Goods received on the order and not yet billed show as "received, not invoiced"; an order-linked stock **Receipt** writes no expense. A direct receipt keeps its own expense.
_Avoid_: bill, receipt (for the invoice), payment

**Supplier return** (fr: **Retour fournisseur**):
Parts sent back from a **Store** to the **Supplier** against an order receipt, at the price the supplier charged; the quantity becomes expected again on the order. Not a stock **Return**, which brings parts back from an issue.
_Avoid_: return (alone), refund (that is money, recorded as a negative supplier payment)

**Price difference** (fr: **Écart de prix d'achat**):
The gap between a **Supplier invoice** price and the value the parts entered the store at. The share for units the store still holds changes the store's value; the rest is a branch cost in its own category. Posted issues are never re-costed.
_Avoid_: variance (in the UI), price adjustment

**Transfer order** (fr: **Bon de transfert**):
An instruction to move parts between two **Stores** of the same company. Dispatched parts remain company stock in transit until the destination accounts for them.
_Avoid_: purchase order, vehicle transfer

**Receipt** (fr: **Réception**), **Issue** (fr: **Sortie**), **Return** (fr: **Retour**), **Adjustment** (fr: **Ajustement**):
The four stock movements: parts in from a supplier, parts out to a work order or a vehicle, parts back from an issue, and the correction: of the quantity after an approved count, or of the store's value alone, which no count made. "Sortie" names a stock issue only, never money spent (that is an **Expense**). A stock **Issue** is not a reported vehicle problem (fr: Signalement), and a stock **Receipt** is not the paper receipt behind an entry (**Evidence State**); say "stock issue" and "stock receipt" where both could be meant.
_Avoid_: purchase (for a receipt), consumption, write-off (for an adjustment)

**Count** (fr: **Inventaire**):
Counting a part in the store and entering the physical quantity; the difference waits for approval by someone other than the counter. The counting act only, never the module's name: the module is **Stock**.
_Avoid_: stocktake, inventory (as a module name)

**Revenue** (fr: **Recettes**):
Money the company earns for its work (freight, fares), recorded as revenue entries.
_Avoid_: money in, entrées, income, sales

**Expense** (fr: **Dépense**):
Money spent to run the company, recorded as an expense entry, on a vehicle or not.
_Avoid_: money out, sorties, cost entry

**Settlement** (fr: **Règlement**; on screen **To settle** / **À régler**):
The answer to "Who paid?" for one repair, covering all its cost lines: **The cash desk** / **La caisse**, with the cash it gave; **Me** / **Moi**, or another person, with their own money; or **Not paid yet** / **Pas encore payé**. It says what is still **to give** / **à remettre**, **to take back** / **à récupérer** or **to pay** / **à payer**. "Our store" / "Notre magasin" is a stock **Issue**, never a settlement (ADR-0019).
_Avoid_: debt, advance, reimbursement (in the UI), balance

**Payment** (fr: **Paiement**):
Money that moved against a **Settlement**: when, how much, by which method, recorded by somebody other than the person concerned. It may be a part of what is owed, is cancelled and never edited, and is never an **Expense**: the cost was counted once, when the repair was recorded. ROUTIQ says how it was paid, not what is left in the cash box.
_Avoid_: expense, second expense, disbursement, décaissement

**Profit** (fr: **Bénéfice**; below zero **Loss** / **Perte**):
Revenue minus expenses recorded in ROUTIQ for the period and scope on screen. Not the accountant's profit: taxes, loan repayments and depreciation are not in it. A negative profit is shown as a Loss, never as a negative profit. Shown only when the company records revenue; an Internal Fleet sees expenses and cost per km instead.
_Avoid_: contribution, margin, marge, net income, gross profit

**Vehicle Profit** (fr: **Bénéfice du véhicule**; the preset word on screen, e.g. Bénéfice du camion):
Revenue recorded on one vehicle minus the expenses recorded on it. Company Costs are never spread across vehicles, so the vehicle profits add up to more than the company's Profit.
_Avoid_: contribution, vehicle margin

**Company Costs** (fr: **Frais généraux**):
Expenses not recorded on any vehicle: office rent, office staff, phones. Company profit = the sum of Vehicle Profits − Company Costs (+ any revenue recorded with no vehicle).
_Avoid_: overheads, shared costs, indirect costs (in the UI)

**Dashboard** (fr: **Tableau de bord**) and **Overview** (fr: **Vue d'ensemble**):
The Dashboard is Home. It is made of **cards** (fr: **cartes**): each role starts with its default (fr: **tableau standard**), and each person arranges their own copy. Every module page and record page opens on an Overview tab (that page's dashboard: summary, tiles, why, To do), followed by its work tabs.
_Avoid_: driver, pilotage, cockpit

**Theme** (fr: **Thème**):
One of the four ready-made looks of the app that a company picks for everyone: ROUTIQ, Océan, Forêt, Prune. Null means nobody has chosen, and the app looks like ROUTIQ. Light or dark is not a theme; it is each person's own Appearance.
_Avoid_: company colour, accent colour, skin

**Template Preset**:
A named bundle of terminology, categories, required fields, and custom-field definitions that shapes ROUTIQ for one kind of asset-operating business (e.g. TRUCKING, PASSENGER_TRANSPORT).
_Avoid_: theme, profile, business type (as a schema concept)

**Workspace** (on screen: **Company**, fr: **Entreprise**):
One onboarded business tenant; the isolation boundary for all data and configuration.
_Avoid_: account, organization, company (in code)

**Workflow**:
How data moves between people in a Workspace — the combination of **Approval Chains** and **Entry Roles**; always tenant data, never tenant code.
_Avoid_: process engine, state machine (workflows do NOT include lifecycle states)

**Approval Chain**:
Tenant-configured rules deciding which role must approve a command, per category, branch, and amount band.
_Avoid_: sign-off flow, validation chain

**Entry Role**:
Which role may execute which command and see which form sections at each point of a record's life.
_Avoid_: permission set, profile

**Lifecycle**:
The fixed, code-defined status sequence of a record (e.g. a trip: PLANNED → OPEN → CLOSED, or PLANNED → CANCELLED, ADR-0012); invariants hang off it. Tenants may relabel statuses, never restructure them.
_Avoid_: workflow (lifecycles are not workflows), custom status

**Planned Trip** (fr: **Trajet planifié** / **Voyage planifié**, by preset):
A trip booked for a date before it starts: the same trip record in status PLANNED, with a planned start, and a vehicle and driver that may wait. Starting it on the day sets its actual start and makes it the running trip (shown "En cours" / "In progress"); cancelling it keeps it with a reason (ADR-0012). Part of the Scheduling module.
_Avoid_: booking, reservation, order (as a separate record), draft trip

**Delivery** (fr: **Livraison**):
The recorded fact that goods were handed over on a trip: when, who received them, an optional photo of the signed note, on the trip or one of its stages. Append-only; it never changes the trip's status. A trip stays In progress until it is closed (ADR-0012).
_Avoid_: delivered status, proof of delivery (as a status), completion

**Import** (fr: **Importation**):
Bringing a company's existing records into ROUTIQ from one of its own Excel or CSV files: one file and one kind of record, prepared as a draft, checked, then confirmed (ADR-0021). Each row is saved by the same command as the form. Planned; only vehicles from a CSV template are built.
_Avoid_: migration (in the UI), backfill, bulk upload

**Import Row** (fr: **Ligne**):
One line of an imported file: what the file said, never changed, and what the person changed beside it. The records it created point back to it.
_Avoid_: staging record

**Background Job**:
Work the server still has to do outside a request, such as running an Import or sending an email. Holds ids only and can run more than once safely (ADR-0022). Never a word in the UI.
_Avoid_: task, queue message, cron

**Starter Pack**:
A versioned data file of categories and approval defaults for one Template Preset, replayed through ordinary commands when a Workspace is provisioned — never applied retroactively to existing Workspaces.
_Avoid_: seed script, fixture (packs go through the command pipeline; fixtures bypass it)

**Provisioning**:
The vendor-only act of creating a Workspace: workspace + its branches (one or many) + admin user + module flags + enabled presets + starter pack replay, as one audited command. Tenants never provision.
_Avoid_: signup, self-service onboarding

**Vendor Operator**:
The software vendor's own principal — no workspace binding, accepted only by provisioning and platform commands, invoked via CLI today and from the **Console** once its module screens are built (ADR-0020). In the Console each member of our team is one Vendor Operator with a named account; the CLI has an identity of its own. Never a tenant user; never used for tenant business commands.
_Avoid_: super admin (implies an in-app tenant role), root user

**Console**:
The vendor's own web app, on its own host, where a Vendor Operator lists every Workspace and changes its Module Entitlements. It reads a Workspace's setup (name, code, presets, branches, modules), never its trips, money, people or customers (ADR-0020). Only its sign-in is built.
_Avoid_: admin panel, back office, super admin console

**Branch**:
An operating location of a Workspace (fr: **Agence**); every operational record belongs to exactly one. Deactivated, never deleted; codes are immutable. Both code and name identify a Branch uniquely within its Workspace — codes never change, names may be renamed but never collide.
_Avoid_: site, location, department, git-style branch

**Branch Scope**:
The set of Branches a user's membership grants access to — the server-derived authorization boundary. Reads and commands can never reach outside it; the client never chooses it.
_Avoid_: branch filter, current branch

**Ambient Branch**:
The single Branch a user is currently viewing through, chosen in the shell switcher — a client-side lens that narrows collections *within* their Branch Scope. Never an access boundary: switching grants nothing, and record identity stays workspace-scoped. It narrows collections and their filters only — never what a command may reference, and never attention signals (badges count the whole Branch Scope).
_Avoid_: active branch, selected branch (implies per-screen state), branch scope

**Module Entitlement**:
The vendor-granted right of a Workspace to use a module (maintenance, stock, …). Platform-scope: only the Vendor Operator changes it (ADR-0005); tenants see it read-only. Distinct from an Entry Role, which governs who *within* an entitled Workspace may act.
_Avoid_: feature flag (implies tenant- or dev-toggleable), plan/tier (no billing model yet)

## Relationships

- A **Workspace** belongs to exactly one **Asset-Operating Business**
- A **Workspace** enables one or more **Template Presets**; forms and commands accept only enabled ones
- Every asset and activity stamps the single **Template Preset** it was created under
- A **Workspace** has one or more **Branches**; a user's **Branch Scope** is a subset of them, and the **Ambient Branch** is always one Branch within that scope (or none = whole scope)

## Example dialogue

> **Dev:** "A retail store wants to sign up — which **Template Preset** do we give them?"
> **Domain expert:** "Its delivery vehicles can be an **Internal Fleet**, with the parts store that keeps them running and the **Suppliers** it pays. Its retail goods and sales are outside ROUTIQ's scope; fleet support does not make ROUTIQ a retail system."

## Flagged ambiguities

- **Categories (resolved 2026-07-30):** categories are runtime tenant data edited through audited commands (create / relabel / deactivate — never delete, records reference codes). Seeded per enabled preset via **Starter Packs**, not one flat union list.

- **Scope (historical 2026-07-29, refined by the internal-fleet direction):** the original profit-center-only test excluded a store. The current boundary admits a company's operated fleet, the parts store that serves it, its **Suppliers** and, for transport companies, its customers (trips, money, unpaid balance, rates), without admitting the buyer's retail goods or sales (ADR-0014, 2026-12-13). The refusal of configurable entities and a general business engine remains.
- **"Workflow" (resolved 2026-07-29):** pinned to **Approval Chains** + **Entry Roles**, both tenant data. **Lifecycles** (status machines) stay fixed code with configurable labels — per-tenant state machines are the refused configuration engine.
- **Template binding (resolved 2026-07-29; server enforcement shipped 2026-07-30):** a Workspace enables a SET of Template Presets (mixed fleets are real in Cameroon); single-preset tenants see single-preset UX. Enforced server-side like module flags — `workspace_templates` rows written at Provisioning, checked in the command pipeline (`PRESET_DISABLED`). Workspaces with zero rows (pre-provisioning pilots) are grandfathered all-enabled with a `preset.unenforced` warning until backfilled. Remaining gap: web UX still shows both presets to single-preset tenants.
- **Roles and people (resolved 2026-09-27; roles built 2026-10, people not yet):** six fixed Roles named in the pilot team's words replace ADMIN/OPS_MANAGER/FIELD_SUBMITTER/MAINTENANCE/FINANCE_APPROVER/EXECUTIVE_VIEWER (ADR-0009). Persons and App Access stay separate records shown as one Personnel list; every App Access belongs to one Person; Custodian becomes Assigned Driver (ADR-0010). Feature map: [roles and access](docs/reference/roles-and-access.md).
- **Vehicle workspace terms (2026-09-25):** Off the road (then called Grounded), Attention Item, Evidence State, Note and Vehicle History, and the refined Custodian and Availability, describe behaviour implemented on `feat/maintenance-on-develop` (#44), not yet merged to `develop`. See [the vehicle workspace reference](docs/reference/vehicle-workspace-v1.md).
- **Planned trips and delivery (decided 2026-10-08, not built):** a booking is the trip record in status PLANNED, not a second record; delivery is a fact, not a status; drivers see the trip price only when the company turns it on (ADR-0012, #332, #344).
- **The team's request list is scope (decided 2026-12-13, ADR-0014):** docs that deferred or forbade a request were rewritten. The go-live gate is backups, the production box, PIN sign-in, the eight open PRs and a Stock base; everything else is planned in the owner's order. Known Km, Utilization, Cost of Ownership and Supplier above follow from it.
- **Money words and dashboards (decided 2026-10-10):** the UI uses Revenue, Expense, Profit / Loss, Vehicle Profit and Company Costs only; "contribution", "margin" and Entrées/Sorties go. Home is the Dashboard and every page opens on an Overview tab; no page shows a summary sentence any more, because each one starts with its result (2026-12-24).
- **Terminology variance (resolved 2026-07-29):** a tenant's words come from its enabled **Template Presets** (preset-level string overlays merged over base locale) plus its own category labels. Per-tenant renames of UI terms are NOT built — market survey: 4 of 5 mature vertical SaaS offer at most a two-value toggle. Revisit only if a paying tenant refuses the preset's word.
