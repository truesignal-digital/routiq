# A payment is its own record, never a second expense

An expense says what something cost. Nothing says who paid for it, whether the
person who paid got the money back, or whether the garage is still waiting. A
repair under the approval limit is stored as "cash" without asking. ROUTIQ gets
one payment record. It serves repairs first (#891), then supplier bills (#99),
payments on purchase orders ([ADR-0017](0017-orders-wait-for-a-second-person.md))
and customers who owe. (Owner decision 2026-12-25.) How it is built is in
[the payments spec](../specs/payments.md).

## Decision

- **Finishing a repair with a cost asks who paid.** The cash desk, me, not paid
  yet, or our store. Parts from the store move no money and keep their own path.
- **The cost counts once,** on the day of the repair. A payment has no category
  and no posting, so it cannot change a profit, a budget or a truck's cost.
- **What is owed is worked out, never typed.** It is the posted cost less the
  payments. An expense waiting for approval owes nothing yet, and a refused or
  cancelled one owes nothing at all.
- **Payments come in parts until nothing is left.** One above what is owed is
  refused. Two people paying at the same moment cannot pay twice.
- **Nobody records a payment to themselves,** at any role, and nobody cancels
  one made to themselves. Someone else does it, or it stays owed.
- **A payment is never edited.** A wrong one is cancelled by a second record.
  An expense is not cancelled while that would leave more paid than owed: the
  payment is cancelled first.
- **A closed month does not stop a payment.** It keeps its true date and counts
  in the current month.
- **ROUTIQ records how money was paid, not how much is left.** There is no cash
  box balance or MoMo account.
- **Old expenses stay as they are.** Nobody was asked who paid, so the screen
  shows neither "paid" nor "owed" for them.

## Who

| | Director | Administrator | Finance | Cashier | Technician |
|---|---|---|---|---|---|
| Say who paid, when recording a repair cost | ✓ | ✓ | – | – | ✓ |
| See everything that is owed | ✓ | ✓ | ✓ | ✓ | what they are owed or hold |
| Record a payment | ✓ | – | ✓ | ✓ cash, MoMo, Orange Money | – |
| Cancel a payment | ✓ | – | ✓ | – | – |

Branch access applies to all of it. A person to pay back goes to the cash desk
and Finance; a garage to pay goes to Finance.

## Alternatives

- **A "paid" switch on the expense.** Cheaper, but it cannot hold two part
  payments, or say who paid and when.
- **A second expense when the technician is paid back.** The repair would cost
  the truck twice.
- **Ask who paid and stop there.** The answer would lead to nothing: Hervé
  would still have to go and ask for the money.

## Later, on the same record

Cash handed out before the work, payments on purchase orders, supplier
invoices, and customers' payments. Each needs its own decision on what it owes;
none needs a second payment table.
