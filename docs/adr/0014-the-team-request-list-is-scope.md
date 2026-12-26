# The team's request list is ROUTIQ's scope

The list of requests the pilot team sent (December wording, many drawn from
Fleetio) is now ROUTIQ's scope. A doc that deferred or forbade one of those
requests changes to match. Nothing on the list is "not in product" without the
owner's word. (Owner decision 2026-12-13, #36.)

The go-live gate is a cut, not the whole list:

- backups, the production box and PIN sign-in;
- the eight open PRs (#741–#744, #748–#751);
- a Stock base.

Everything else is in scope and planned, built after the gate in this order:

1. Supplier list, built with Stock.
2. Km from any odometer reading, and the odometer asked on every form that
   touches a vehicle (fuel, repair, problem report).
3. Notifications, in-app and by email.
4. Service reminders.
5. Cost of Ownership and Utilization cards.
6. Fuel litres on the fuel entry; fuel type and tank size on the vehicle.
7. Warranties.
8. QR codes.
9. Scheduled email reports.
10. Drag-and-drop dashboards, after the dashboard rethink reports.
11. Tires as stock parts.
12. Walk-round inspection checklist.
13. Customers: trips, money, unpaid balance, rates.

Task duration stays Later. So did purchase orders, until
[ADR-0017](0017-orders-wait-for-a-second-person.md) put them ahead of this list
on 2026-12-22.

**Added 2026-12-25:** the import of a company's existing records, for every kind of
record, is scope and is built now, ahead of the rest of this list
([ADR-0021](0021-a-company-brings-its-own-files.md)). Its fuel slice follows item 6.

None of this is built on `develop` at the time of writing. Each item is
described as planned until its PR merges.

What the owner decided for each:

- **Stock (go-live).** Receipts only, no purchase orders. Value at weighted
  average (decided on #27). No seventh role: the Technicien receives and
  issues parts, the Administrateur approves count adjustments. History per
  part lists every receipt (date, supplier, quantity, price). The spec is
  written separately.
- **Suppliers.** One list of the companies the fleet pays (garages, fuel
  stations, parts sellers), picked on expenses, fuel entries and stock
  receipts instead of typed text. Report: spend per supplier per period. This
  also answers "where was the fuel bought".
- **Known Km.** Counts from any odometer reading (a trip, a fuel entry, a
  repair, a reading on its own), not only from closed trips. Built in #755.
- **Utilization.** Average km per day and per month, per vehicle.
- **Cost of Ownership.** Purchase price plus every recorded expense since
  purchase, grouped (fuel, repairs, documents, other), minus the sale price
  once sold. No depreciation. The card lists what it includes and from which
  date.
- **Notifications.** In-app and email, both. First events: work order
  refused, repair check refused, approval waiting on you, service reminder
  due, document expiring, receipt missing. Email goes through Resend behind
  one small mail interface; the sender address is read from the environment.
  Email is optional on a person (no address means in-app only) and required
  for Direction, Administrateur and Finance. Notifications are outside the
  gate and third in the order above.
- **Service reminders.** Triggered by km or time, whichever comes first.
  Defined once, attached to many vehicles. Due ones show in the to-do list.
  Closing a work order made from a reminder restarts its count.
- **Fuel.** Warn when the litres exceed the tank; never block.
- **Warranties.** On vehicles: start date, end date, km limit, supplier,
  document; a work order on a covered vehicle says it is still under warranty.
  Parts get the same fields on the stock receipt. Tools only when they are
  registered as assets.
- **QR codes.** Open the vehicle page after sign-in. One on the vehicle page,
  plus one printable sheet for all vehicles.
- **Scheduled reports.** By email. The first is the monthly money per vehicle
  as the Excel file from #750. The administrator picks who receives it and on
  which day; each person has their own schedule.
- **Dashboards.** Drag-and-drop widgets saved per account. Every useful
  dashboard ships ready-made; an administrator can build, assign and edit
  dashboards but does not have to. The design is owned by a separate thread.
- **Tires.** First as stock parts fitted through a work order, with the wheel
  position. Later, each tire followed on its own with tread depth and
  pressure.
- **Inspection.** Now: close the gaps in the check after a repair (photo on
  refusal, notice to the technician, a refusal reopens the problem). Later, as
  its own feature: the walk-round checklist before departure.
- **Customers.** Transport companies only: the customer's trips and money,
  the unpaid balance per customer, and transport services at a rate per
  customer. The buyer's own retail goods and sales stay out.

Why:

- **The owner decided it.** The team that will use ROUTIQ wrote the list; the
  owner made it the scope on 2026-12-13 rather than filtering it against the
  older docs.
- **The first buyer needs it.** The first buyer is an internal fleet that
  keeps a parts store. Stock, suppliers and reminders are its daily work.
- **The older deferrals waited for inputs that are now defined.** Utilization
  and Cost of Ownership were deferred "until their inputs, coverage and
  denominators are specified". The definitions above specify them.

What does not change:

- One command layer and one write path; append-only corrections; money as
  `bigint` minor units (XAF exponent 0); tenant isolation with composite
  foreign keys; modules as vendor-granted entitlements (ADR-0005).
- Six fixed roles (ADR-0009). Stock adds no role.
- No configuration engine (ADR-0004). Scheduled reports send a fixed report;
  dashboards arrange ready-made widgets.
- The retail boundary. ROUTIQ admits the fleet's parts store, its suppliers
  and, for transport companies, its customers. It never admits the buyer's
  retail goods or sales.

This supersedes in part:

- ADR-0010: "Garages, fuel stations and suppliers are counterparties now and a
  Suppliers list later". The Supplier list is planned first, built with Stock.
- ARCHITECTURE.md §5.5 (in-app only, email deferred), §12 question 8, and
  §13 decisions 13 (stock without valuation) and 22 (in-app only at MTP).
- The deferrals in `CONTEXT.md`, `docs/concepts/internal-fleet-product-scope.md`,
  `docs/reference/vehicle-workspace-v1.md` and the planned-modules line in
  `AGENTS.md`, rewritten in the same change.

Consequences:

- **On-prem mail is a known gap.** Resend is a cloud service, so an on-prem
  appliance without internet sends no email. The owner parked on-prem mail on
  2026-12-13; ARCHITECTURE.md §6a records it.
- A person record gains an optional email address when notifications are
  built. Sign-in stays username and PIN; email is never a sign-in path for
  field roles.
