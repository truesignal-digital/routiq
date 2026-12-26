# Payments: who paid for a repair, and what is still owed

Decisions: [ADR-0019](../adr/0019-a-payment-is-not-an-expense.md). Issues: #891, #99.
Prototype: [who-paid-for-the-repair.html](../design/consistency/prototypes/who-paid-for-the-repair.html).

## Examples

| Answer | Cost of the repair | Afterwards |
|---|---:|---|
| The cash desk, gave 40 000 | 35 000 | Cash desk: "Take back 5 000 FCFA from Hervé" |
| The cash desk, gave 30 000 | 35 000 | Cash desk: "Give 5 000 FCFA to Hervé" |
| The cash desk, gave 35 000 | 35 000 | Nothing left to do |
| Me | 35 000 | Cash desk: "Give 35 000 FCFA to Hervé" |
| Not paid yet, Garage Akwa | 35 000 | Finance: "Pay 35 000 FCFA to Garage Akwa" |
| Our store | part's store cost | Nothing in Money, as today |

## Data

One **settlement** per answer. It covers every cost line of that answer, so two
lines for one repair make one amount to give.

- `expense_settlements`: id, workspace, branch (the truck's), `paid_by`
  (`CASH_DESK`, `PERSON`, `NOT_PAID`), `person_id` (who paid, or held the cash;
  null when the caller has no person on the list, and then the caller is the
  person concerned), `currency` (one per answer),
  `party_id` and `payee_name` (who is owed when `NOT_PAID`),
  `cash_given_minor` (`CASH_DESK` only), command, time. CHECKs keep each answer
  to its own columns. Never updated.
- `financial_entries.settlement_id`: nullable, set at insert, never changed. Null
  means nobody was asked.
- `payments`: id, workspace, branch, `settlement_id`, `direction` (`OUT`, `IN`),
  `amount_minor`, `currency`, `method` (`CASH`, `MOMO`, `OM`, `BANK`, `OTHER`),
  `reference`, `paid_on` (never in the future), `counts_on`, `note`,
  `reverses_payment_id` (unique), reason, command, time. A cancellation carries
  the negated amount. No UPDATE or DELETE for the runtime role.
- `counts_on` is `paid_on`, or today's business date when the month of `paid_on`
  is locked. A payment writes no posting.
- `financial_entries.payment_method` gains `ON_ACCOUNT`: the company had paid
  nothing when the cost was recorded. The server writes it for `PERSON` and
  `NOT_PAID`; no command accepts it. `CASH_DESK` writes `CASH`.

## What is owed

`posted` is the sum of the settlement's POSTED entries; `paid` is payments out
less payments in, cancellations included.

- `PERSON`, `NOT_PAID`: to pay = posted − paid.
- `CASH_DESK`: nothing while a line waits. After that, cash given is compared
  with two sums: `posted`, and `declared`, every line of the answer whatever
  became of it. Given less than posted: the difference is to give. Given more
  than declared: the difference is to take back. Payments already made count.
- A refused line owes nothing. If a `CASH_DESK` line is refused or cancelled, its
  amount is not turned into a debt of the technician, which is why cash to take
  back is measured against `declared`; the refusal stays in To do. ROUTIQ then no
  longer says who holds that cash.

## Commands

- `complete-work-order` v3: v2 plus one `settlement` for the whole close,
  required when there are cost lines and refused when there are none. v1 and v2
  keep working and write no settlement. Lines no longer carry `paymentMethod`.
- `complete-work-order` v4: v3 plus an optional `supplierId` or
  `counterpartyName`, the garage already paid by the cash desk or a person. Not
  with `NOT_PAID`, where the settlement names who waits. v3 keeps working.
- `record-expense` v4: v3 plus an optional `settlement`, allowed only when the
  entry names a work order. The form asks it there and nowhere else. This is the
  garage's bill that arrives after the repair.
- A settlement in either: `{ paidBy: "CASH_DESK", cashGivenMinor }`,
  `{ paidBy: "PERSON", personId? }`,
  `{ paidBy: "NOT_PAID", supplierId? | payeeName? }`. Without `personId` the
  person is the caller's own; a caller with no person on the list is the person
  concerned as the account that recorded it, and nothing makes them pick one.
  Not paid with neither supplier nor name is accepted with a warning.
- `record-payment` v1: payment id, settlement, direction, amount, method,
  reference, date, note, files. Refused: more than is owed, the wrong direction,
  a payment to or from the caller, a cashier using bank or other.
- `reverse-payment` v1: reason from the same list as cancelling an entry.
- `reverse-entry` refuses when it would leave more paid than owed
  (`ENTRY_HAS_PAYMENTS`): cancel the payment first. Cash taken back never blocks.
- All of them, and approving, refusing or editing an entry, first take one
  advisory lock on the settlement, then the entries, then the month, so two
  payments at once cannot pass together and none can deadlock. It is not a row
  lock: that needs UPDATE, which the runtime role does not have on settlements.

Every command belongs to `FINANCE`. With Money off the question is not asked.
With Stock off, "Our store" is not shown.

## Screens

- **Finish a repair:** four tiles with icon and word. The amount given starts
  empty and is asked for: filling in the cost would answer for the technician.
  When the cash desk or a person paid, "Which garage?" may be left empty. "Our
  store" opens the existing way to take parts.
- **To do:** "Give 35 000 FCFA to Hervé", "Take back 5 000 FCFA from Hervé" (cash
  desk and Finance), "Pay 35 000 FCFA to Garage Akwa" (Finance). Never shown to
  the person concerned. One tap opens the payment dialog, already filled in. The
  cash desk has them first on its first page. The oldest five of each kind have
  their own line, naming the vehicle and the repair; the rest are counted.
- **Money › To settle:** what is owed to and by people and suppliers, the oldest
  first, exportable like every list. A row says who gives to whom and adds up on
  its own, on screen and in the file: cost, already paid out, left. Cash given
  counts as paid out. A row opens the expense in the side panel, where paying is
  the main button for whoever may pay.
- **The expense and the repair:** who paid, what was paid and what is left, with
  each payment. The technician, who has no Money page, sees "The cash desk owes
  you 35 000 FCFA" on the repair, and the total on their first page: what they
  are owed and what they must give back, never one difference, each opening to
  its repairs. Nothing owed, no card. A reader who cannot pay sees what is left,
  not an order to pay.

## Proof

Each row of the table above end to end; part payments to zero; overpayment;
two payments at the same moment; a Director paying themselves; a closed month;
an expense waiting, refused and cancelled; v2 close unchanged; the truck's cost,
the month's result and supplier spend the same before and after a payment;
branch and role refusals; replayed command.
