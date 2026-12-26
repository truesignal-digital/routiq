# A company brings its own files

A new company moves its existing records into ROUTIQ by importing its own Excel
or CSV files, with its own column names. The import is ROUTIQ's migration
system, for every kind of record and not only vehicles: the person matches the
columns, fixes bad rows on the screen, checks the result, and our server does
the work. (Owner decision 2026-12-25, #917.)

Three rules below are recommendations the owner has seen and not yet confirmed,
marked **(recommended)**. They are built as written and can change.

## Decision

- **The frame is core, the records are not.** Core owns the file, the columns,
  the fixes, the check, the run and the result. Each module registers the kinds
  of record it can import, the way it registers its commands: the fields, the
  order between kinds, how a row becomes commands, how to recognise a record
  that is already there, and who may confirm. Suppliers are a core kind; people
  come with the Trips module, like the command that registers them. A kind whose module is off is not offered, and the screen says why.
- **One place for every kind.** Import is a page under company settings, because
  a company imports mostly when it starts. The vehicle, supplier and stock lists
  link to it with their kind chosen. It has no line of its own in the sidebar.
- **Every row goes through the normal commands**, one transaction each, with
  the same checks as the form. There is no bulk command and no direct insert.
- **One import is one file and one kind.** Several sheets of the same kind
  belong to one import, such as twelve months of expenses. A workbook with
  several kinds is imported once per kind.
- **The original is never changed.** The file is kept as a source artifact. Each
  row keeps what the file said, and what the person changed is stored beside it.
  Columns that hold pay or PIN codes are never copied out of the file.
- **What we cannot read is a question.** It never becomes 0 or an empty cell.
  Three choices are also questions, not notes: using the plate as the permanent
  vehicle code, importing rows hidden in Excel, and copying a date down into the
  empty cells below it. When an expense file has no branch, category or payment
  method, the person answers once for the whole file **(recommended)**.
- **Total out equals total in, and the person sees both.** Rows in the file =
  new + already in ROUTIQ + left out. A total printed in the file is compared
  with ours and the difference explained. After the run, the count comes from
  the records themselves.
- **Direction and an Administrator import (recommended).** The rows run as the
  person who confirms, so their role and branches apply. Only Direction confirms
  old money.
- **An import approves nothing on the side.** Under the default rules, a row
  Direction confirms needs no second person, with one exception: a fill of more
  litres than the vehicle's tank holds waits for one, as it does when Direction
  records it by hand. When a company's own rule asks for a second person, some
  commands store the record as waiting and the others are refused. The check says
  how many rows will wait and how many will be refused, before the person
  confirms.
- **Nothing is saved twice.** The same file cannot open a second import of the
  same kind, unless the first was discarded: it opens the first one. One import
  runs at a time in a company. "Already in ROUTIQ" is checked when the person
  looks, when they confirm, and again inside the transaction that saves the row.
  Exact repeats can be real, so expenses are matched on the customer's own
  reference and compared by count, and the person decides.
- **The database refuses a second save of the same row.** The idempotency key of
  each command comes from the import row's own id and the command's name, so two
  runners on one row save it once and the second gets the first result back. The
  key never comes from what the row says: two equal expenses are two rows, and
  both are kept.
- **Refused rows are fixed in the same import** and confirmed again. Rows
  already saved are skipped, because each command keeps the row it came from.
- **There is no "cancel the whole import" (recommended).** The last screen says
  so before the person confirms. A draft can be discarded. A saved record is
  corrected like any other.
- **An old expense never lands in the current month.** An entry whose month is
  closed normally posts to the current month, also when the month closes while
  the entry waits for approval. An imported entry is refused instead. ROUTIQ
  knows it by the command that created it, which names its import row, so there
  is no new field in a shipped payload and nothing extra is stored. Direction
  reopens the month, imports and closes it again. Cancelling an imported entry
  of a closed month needs the month reopened too.
- **The same expense is not saved twice.** The check against what ROUTIQ already
  has runs again on each row as it is saved. Equal expenses can be real, so they
  are compared by count and by the company's own reference, and the person
  decides. A decision to import covers the rows the person was shown and what
  they were compared with. When another row joins them, or an equal expense is
  recorded since, the question opens again. A decision to leave out also covers
  the rows that join later. One row can be brought back by itself, and that
  decision covers only what the person saw the row compared with.
- **Two gaps in that check are accepted.** An equal expense saved in the same
  instant as an imported row can pass both checks, since neither sees the other.
  While the import runs, each row is compared with what was recorded after the
  confirmation, so an older expense still waiting for approval that somebody
  changes in those minutes to equal a row is missed.
- **Litres are never rounded or guessed on their own.** ROUTIQ keeps one decimal,
  so a file with more is a question. A tank written "2 x 300" is a cell to fix.
  A list of expenses reads like a list of fills, so a row without litres is
  asked about before it is saved as fuel. A fill that names its odometer also
  saves the reading.
- **An old expense does not count as missing its receipt.** Its evidence state is
  "imported": the paper is in the company's own files.
- **A refund is income, never an expense below zero.** The person picks the
  income category or leaves the row out.
- **No `IMPORTED_HISTORY` class.** An imported record is known by the row it came
  from. The origin stays `CSV_IMPORT` for Excel files too, since shipped payloads
  do not change.

## Built, and still to build

| Slice | State |
|---|---|
| Vehicles, start to finish, from the company's own file | Built (#919); it replaced the exact CSV template sent by the browser |
| Suppliers, parts and starting stock | Built (#920) |
| People, odometer readings and vehicle papers | Built (#921) |
| Old expenses | Built (#922) |
| Fuel with litres, and each vehicle's fuel type and tank | Built (#923) |

Not in the first version: remembering past column matches, splitting one column
in two, keeping rows for a module that is off, several kinds in one import, and
special rights for Finance.

## Open for the owner

Until these are answered, the import asks the person and never fills in a value:

- which "in service" date an imported vehicle gets;
- whether vehicles already sold are imported for their history;
- whether an old expense may say "payment method not recorded". No such value
  exists today.

## Alternatives

- **Finance signs a summary of the batch and soft checks are skipped**, as
  `ARCHITECTURE.md` said until now. It needs a second approval path, and records
  nobody checked. Direction already posts at any amount, so its confirmation is
  enough under the rules that exist.
- **The browser sends the rows, as today.** The import stops when the tab closes
  or the connection drops.
- **One command for the whole file.** One bad row would lose the others, and the
  company's numbering would stay locked for the whole run.
- **Undo the whole import.** Some records would already be used by then, and
  several kinds have no reversal yet. It can be added later.

## Consequences

- `commands` gains a nullable link to the import row. The runner sets it; it is
  never read from a request.
- The run is a background job
  ([ADR-0022](0022-background-work-in-our-own-table.md)). A restart does not lose
  it. If the person who confirmed loses their access, it stops, and another
  authorised person confirms the rest.
- `start-import` has to read the stored file before its transaction, which no
  command can do today.
- A file over the size limit is refused with the reason, never cut short. The
  limit is set after measuring.
- Stock and purchase orders are off in a new company, so the vendor turns Stock
  on before a stock file can be imported.
