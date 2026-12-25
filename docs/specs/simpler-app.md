# A simpler app, on every page

Owner decision, 2026-12-24. ROUTIQ has to work for someone who opens it for the
first time, does not know its words, and does not know who approves what in the
company. This spec holds the rules every page follows and the new parts the
pages share. `docs/design/consistency/` still decides how a screen is drawn,
`CONTEXT.md` decides words, and ADR-0018 decides where a form opens.

## The test

A person who has never seen the app can do these without help, in French, on a
360 px phone: say a truck has a problem, record an expense, buy fuel, leave on a
trip, start and finish a repair, approve something, and find out where a number
came from. If a screen makes them read before they can act, cut the screen.

## Rules for every page

1. **The top of a page is a title, at most one button, and the tabs.** No
   sentence under the title. Everything else a person can start is in Action.
2. **Say a thing once.** A page has no summary that repeats its own tiles, no
   card that repeats another card, and no label that repeats its value.
3. **Normal is quiet.** A row in its normal state shows no status chip: active,
   posted, in service. The chip is for what needs a person: to approve, sent
   back, off the road, inactive, cancelled.
4. **Four filters at most in view.** The rest go behind Filters. Entries and
   Trips keep only the dates in view, and each filter that is on shows as a chip
   that takes it off. Export and column choices sit behind "…". A filter that
   splits a list nobody splits is removed.
5. **Show a control only when it does something.** No pager on one page of rows,
   no column that is empty on every row, no chart or tile that only says zero,
   and no locked action in a list of things to do.
6. **A number explains itself on a tap.** How it is worked out sits behind
   `InfoButton`. Where it came from opens "See how we got this". Nothing depends
   on hovering, because a phone has no hover.
7. **You read in the side panel and type in a dialog** (ADR-0018). One panel
   component for reading, one dialog for typing. The phone's Back button closes
   the one on top.
8. **A form asks in the order a person tells it.** What happened, which truck,
   how much, the photo. Everything optional folds under "More details
   (optional)". A missing receipt or kilometres warns once and never blocks.
9. **After sending, say what happens next.** One line: who acts now, by name and
   role, or that nothing is waiting. The same line shows before sending when it
   is already known. `next-step/` draws it.
10. **An empty list says what will be here and offers the one way to start.** One
    sentence, one button.
11. **One fixed bar on a phone.** Nothing else is pinned over the page.
12. **A missing value says "Not recorded".** Never a dash, a zero or a guess.
13. **A record is titled by what it is.** What was paid for, the route and the
    day. Its number stands first in the line of facts, for finding it again. A
    truck is known by its code, so its code is the title.
14. **One mistake is said once,** under its field, with the cursor in it. Two or
    more also stand in a list at the top of the form.

## Words

- Say what the person did or sees, not what the system did.
- Use the plain word everywhere the old one stood. Testers stumbled on every word
  in the first column:

| Not | English | French |
| --- | --- | --- |
| Grounded | Off the road | À l'arrêt |
| Release to service | Put back on the road | Remettre en route |
| In service and not grounded | Can drive | Peut rouler |
| Safety-critical | Not safe to drive | Empêche de rouler |
| Triage | Plan the repair | Planifier la réparation |
| Completion submitted | Repair finished, to approve | Réparation terminée, à approuver |
| Chronology | What happened | Ce qui s'est passé |
| Commission | Put into service | Mettre en service |
| Odometer | Km reading | Compteur |
| Posted | Counted | Comptée |
| Economic date | Date | Date |
| Posting date | Counted on | Comptée le |
| Posting month, posting period | Accounting month | Mois comptable |
| Posting lines | Split | Répartition |
| Payment reference | Receipt or transfer number | N° de reçu ou de virement |
| Late posting | Counted in a later month | Comptée un autre mois |
| Counterparty | Paid to / from | Payé à / reçu de |
| Supporting document (on money) | Receipt | Reçu |
| Workspace | Company | Entreprise |

- One name for one state, everywhere: **To approve / À approuver** for anything
  that waits for a yes. Not "Awaiting review", "Submitted" or "Pending".
- Revenue, Expenses, Profit, Loss, Company costs. An expense is recorded, never
  paid.
- A person is their name with their role after it: "Boris N. · Administrator".
- Technical stamps (record version, identifiers, "economic date" beside
  "posting date") stay out of the first view. The date something happened is the
  one that shows.

## Action

One button, on every page, for a person who does not know where to go. It sits in
the header on a computer and in the middle of the bottom bar on a phone. It opens
"What do you want to do?" with the things this person's role can do, each said as
something that happened: "A truck has a problem", "We bought fuel", "I finished a
repair". Choosing one shows its form in the same dialog, with a way back.

- Core owns the list, its order, words, icons and roles
  (`apps/web/src/action/choices.ts`). A module names the choices it answers and
  the form each opens in its manifest (`actions`), so a choice goes away with
  its module.
- The list is short: at most seven for a role, most used first. Leaving,
  arriving and a trip already over are one line for a manager and a line each for
  a driver, who starts with the truck they are assigned. The jobs at the store are one line, "I have work to do at the store", that opens a second,
  shorter list: receive, take, order, send, count. "Back" goes one step up. A
  second list with one job left shows that job directly.
- It starts work and never decides it: approving stays on the to-do list and on
  the record.
- People who only capture (Cashier, Driver) see the same list on their first page.

## To do

The Dashboard's list of what waits for this person, whatever module it comes
from. Three kinds, in this order: a truck that is not safe or can't leave, a yes
only this person can give (a work order above the company's amount, a finished
repair, a purchase order, a transfer, a store count, an expense), then money and
papers to complete.

- The reader's own rows come first, under "For you". What waits for someone else
  follows under "Waiting for others", with that person's name.
- One row says one thing and opens where it is done: the record when there is
  one, the list when there are several.
- A row shows to someone who can act on it, or who runs the work and has to know
  whom to ask. Nobody is asked to approve what they entered themselves.
- The row goes away as soon as the thing is done.

## See how we got this

A tap on a money total opens the sum behind it: the parts, then the entries of a
part, then the entry with its receipt and who recorded and approved it. Each step
adds up to the number above it. It never shows a role money it cannot already
read.
