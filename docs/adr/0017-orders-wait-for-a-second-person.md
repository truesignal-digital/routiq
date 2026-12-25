# Purchase and transfer orders wait for a second person

Stock gets two kinds of order. A **purchase order** asks to buy parts from one
supplier for one store. A **transfer order** asks to move parts from one
branch's store to another's. This record amends
[ADR-0014](0014-the-team-request-list-is-scope.md): purchase orders leave
"Later" and are built now, ahead of the rest of that list, then transfer
orders. (Owner decisions 2026-12-22, written in
[the stock orders spec](../specs/stock-management.md#owner-decisions).)

Go-live Stock does not change: it stays direct receipts, with or without a
supplier from the list.

## Decision

- **Every order waits, at any amount.** A new company's approval rules for
  `submit-purchase-order` and `submit-transfer-order` have a band no amount can
  satisfy (at least 1, at most 0), and the handlers store the order as waiting
  whatever the rule says. Money's limits are never read for an order. Limits a
  company can edit come later, on the same `approval_rules` rows; there is no
  second table of limits. That slice also takes the forced review out of the
  handlers.
- **Whoever asked does not decide.** An Administrator or a Director with access
  to the branch decides: the receiving branch for a purchase, the sending
  branch for a transfer.
- **One exception, under its own name.** A Director may approve the purchase
  order they submitted, through `self-approve-purchase-order`, and the order's
  history says so for good. It is a command of its own so the maker check has
  no hole in it. A Director's own transfer still needs somebody else.
- **An order moves nothing.** Stock moves when goods are received, dispatched
  or confirmed. What arrives is a fact: it is recorded up to what the order
  allows, and the rest is kept as a note with a warning.
- **A transfer asks for no more than the sending store can give.** The form and
  the approval refuse more, counting units held for other transfers. The
  dispatch refuses more than was approved or more than the store holds; it is
  the one handover that needs the server. The form shows a person from another
  branch that one quantity, never a price.
- **A delivery is not an expense.** Receiving on an order writes one allocation
  entry: `STOCK_PURCHASE` up and `STOCK_RECEIVED_NOT_INVOICED` down by the same
  amount, so it adds nothing to spend. The supplier's invoice is the expense.
- **An unpaid invoice counts as spend** on its invoice date, "on account". Until
  now an ordinary entry meant money that moved.
- **A price difference goes to the parts still in the store,** for as many
  invoiced units as the store holds, and the rest to the branch's cost.
  Vehicles already served are never re-costed.
- **Transfers belong to Stock, purchases to a new module.** Transfer orders are
  `INVENTORY`. Purchase orders are `PURCHASING`, which needs `INVENTORY` and
  `FINANCE` and is off in every preset. The vendor turns it on for a company
  only once ordering, receiving, invoices and payments all work, so nobody holds
  an invoice they cannot mark paid.
- **Two people for the handover.** Whoever dispatched a transfer cannot confirm
  its arrival. Units that never arrived are settled by an Administrator or a
  Director of the sending branch who did neither.
- **The value follows the parts.** Units leave at the sending store's weighted
  average and arrive at that value. Money moves it on arrival, in one entry per
  branch, through `STOCK_TRANSFER`, which sums to zero over the company. A loss
  is the sending branch's `STOCK_ADJUSTMENT`.

## Built, and still to build

| Rule | State when this record merges |
|---|---|
| Order, approve, reject, approve your own as a Director, cancel, receive | Built, `PURCHASING` off |
| Transfer: ask, approve, reject, cancel, dispatch, confirm, settle | Built |
| Changing an approved order, the supplier's copy, returns to the supplier | Planned |
| Supplier invoices, price differences, payments on the order | Planned; `PURCHASING` stays off until they work |
| Finance and Cashiers opening the purchase orders of their branches | Planned, with invoices and payments |
| Company settings showing the order rules read-only | Planned |
| Limits a company can edit for either order | Planned |

## Alternatives

- **Reuse Money's limits.** One setting fewer, but a company that lets a
  technician record 100 000 FCFA of expense would also let them order for that
  amount, without having decided it.
- **Let small orders pass from the first day.** Faster, and the owner's rule is
  that nothing passes until the company says so. A real band in the same row
  gives it later.
- **Write the expense at delivery, as direct receipts do.** The invoice would
  then count the same goods twice, or have to correct the first entry whenever
  its price differs.
- **Transfers in `PURCHASING`.** They buy nothing and owe nobody, and a company
  with two branches needs them without ordering from suppliers.

## Consequences

- Migrations 0063 to 0065 add the order, receipt and transfer tables, two
  reserved expense categories and the approval rules of the new commands to
  every workspace. They rewrite no row.
- Once a company records a transfer, its stock history holds `TRANSFER_OUT` and
  `TRANSFER_IN` movements that older code cannot read, so the code cannot go
  back alone.
- With one eligible person in a branch, an order stays waiting. Only a
  Director's own purchase has a way through.
- A branch's `STOCK_PURCHASE` is not the value on its shelves: opening stock and
  a direct receipt whose expense waits both add value with no posting. No report
  says the two are equal.
