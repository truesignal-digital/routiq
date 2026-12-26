# Which codes can change

Two codes name something a person set up: a branch's code (`DLA`) and a person's staff number (`DRV001`). The staff number can be changed. The branch code can't.

## Branch code: fixed

Stored in `branches.code`, 2 to 8 capitals or digits, unique in the company. Records point at the branch by its id, so what is at stake is what was built from the code or sent with it.

| Where | How the code is used | If it changed |
|---|---|---|
| Trip and money numbers (`commands/numbering.ts`) | `DLA-2026-00010` is built from the code, the year and a counter, then stored whole | Old numbers keep `DLA`, new ones carry the new code, and the counter carries on, because it belongs to the branch's id. One branch's year is split between two prefixes |
| Reusing a freed code | The new branch's counter starts at 1 | `DLA-2026-00001` would be drawn a second time, for another branch |
| Paper and receipts | People write the number on the waybill and quote it by phone | Nothing in ROUTIQ can correct the paper |
| Commands | Trips, money, stock, purchase and transfer orders, vehicles and people send `branchCode` | A form left open keeps the old code and is refused when it is saved |
| History (`commands` and `audit_events`) | What was sent is kept as it was sent | Old lines name a code that no longer exists |
| Vehicle import file | The branch column accepts the code or the name | A saved spreadsheet with the old code is refused |
| Lists, panels and exports | Read from `branches` each time | Nothing breaks |
| Sign-in | Not used | Nothing breaks |
| Approval limits and a user's branches | Held by the branch's id | Nothing breaks |

The first two rows are why it stays fixed. The branch panel and its form show the code with a lock and one line: "The code appears in record numbers and cannot change."

The name and the time zone can be changed (`rename-branch` v2). No number contains them.

### What the owner can choose

1. **Keep it fixed** (today, recommended). A branch opened with a wrong code is closed and opened again.
2. **Let it change until the first number is drawn.** Nothing has been printed yet, so nothing splits. It covers the usual case, a typing mistake on the day the branch is created.
3. **Let it change from a chosen year.** Numbers of the new year take the new code and the old code stays reserved for that branch. It needs a table of past codes and a rule for forms and files that still send the old one.

## Staff number: can be changed

Stored in `persons.person_code`, optional, up to 40 characters, unique in the company.

| Where | How it is used |
|---|---|
| People list, its search and its export; the crew picker | Shown and searched, read from `persons` each time |
| Trips, vehicles and logins | Point at the person by id |
| Numbers | None is built from it |
| Sign-in | Not used; people sign in with their username |
| History | Keeps the old and the new number |

`update-person` changes it and refuses one that somebody else has. A new number shows on old trips too, because they read it from the person.

## Other codes

A username is how someone signs in, and no command changes it. Vehicle and part codes belong to their own modules and are not covered here.
