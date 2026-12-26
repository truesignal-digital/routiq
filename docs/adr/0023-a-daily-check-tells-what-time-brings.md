# A daily check tells people what time brings

A refused repair has a command behind it, so its notice is written in that
command's transaction. A document that expires and a receipt that never came have
none: nobody does anything, a day passes. Once a day ROUTIQ looks at each
company's records and writes the notices the bell shows. (Technical decision
2026-12-25, #756.)

## Decision

- **It is an ordinary daily job** ([ADR-0022](0022-background-work-in-our-own-table.md)):
  one per company and local day, from 06:00 in the company's own time zone. No
  second timer and no second queue.
- **ROUTIQ writes these notices itself.** They have no command and no actor, and
  the bell names nobody. A daily check may write notices and close them, and
  nothing else. One that must change a business record runs a command, and who
  that command runs as is decided then.
- **It reads the records, never what it did last time.** The table allows one
  notice per person, kind of notice, record and moment, so a check that runs
  twice writes nothing new.
- **It looks back seven days.** A server that was off over a holiday still tells
  what it missed. The same limit guards a company's first check: it tells the
  documents that crossed a line in the last week, never every old one. The To do
  list holds the rest.
- **A document is told twice:** when 30 days are left, and on its last day of
  validity. It goes to the people whose To do list shows it, in the vehicle's
  branch. A document recorded with fewer than 30 days left is told at the next
  check; one recorded already expired is not.
- **A document goes where its vehicle goes.** When the vehicle changes branch,
  the old branch stops seeing its notices. The next check tells the new branch
  what came up in the last seven days; the To do list holds the rest.
- **A missing receipt is told once,** from the day after, to the person who
  recorded the entry and to nobody else. A technician may add a receipt only to
  a repair's costs, so a store receipt they recorded tells nobody. It still
  counts among the receipts missing before the month can close.
- **Imported records tell nobody,** as with every other notice.

## When a notice closes

Each of these stands until its own cause ends, not until the record's next step:
approving an expense does not bring its receipt. Renewing the document, attaching
the receipt or refusing the entry closes the notice in that command. The other
ways it can end (the entry is reversed, its month is closed, the vehicle leaves
the fleet) are found by the next check.

## Alternatives

- **Remember the last run and tell what changed since.** One lost or wrong date
  repeats or drops notices, and it needs its own row per company.
- **Run a command per notice.** It would need a member to act as, and an audit
  event would say somebody did something when nobody did.
- **Compute them when the bell is read.** The bell could not say what is new, and
  an email would have nothing to be sent from.
