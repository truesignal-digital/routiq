# Stock base: spec and slices

For the complete workflow, see [Stock management in ROUTIQ](stock-management.md). It distinguishes this base from the agreed purchasing rules and proposed transfer process.

Spec for issue #32 (map #27, roadmap #36, scope ADR-0014). It gathers every decision already taken on #27, #29, #30 and the owner's decisions of 2026-10-08 and 2026-12-13, and settles what they left to the spec: the module, the tables, the command names, how money moves, which roles read value, and which slices make the go-live Stock base. Nothing decided earlier is reopened. The points below marked **Proposed (owner to confirm)** are built as written unless the owner says otherwise. Proposed 4 (opening stock) was decided by the owner on 2026-12-15 (below).

## What the go-live Stock base is

A workshop store that a Technicien runs from a phone:

1. Create a part, or find it as you type (#753).
2. Receive parts into the store, with the supplier invoice recorded in Money (#757).
3. Issue parts to a work order or a vehicle; the vehicle's cost shows them once (#758).
4. See the value of the store and of each part (#760).
5. Count a part; an Administrateur approves the adjustment (#759).

All five are inside the go-live gate.

**Opening stock.** Parts already on the shelf at go-live enter through an opening receipt: `record-opening-stock`, a receipt with a price that writes no expense in Money, so the store value and the cost of parts issued to vehicles are right from day one (owner, 2026-12-15, deciding Proposed 4). A count (slice 6) is no longer the way in for priced parts: it would value them at 0. Purchase orders, transfers between stores, reservations, batch and serial numbers, barcodes, low-stock alerts and fuel tanks are Later (ARCHITECTURE.md §13 #13 as amended by #29).

Tires are stock parts fitted through a work order, with a wheel position (owner, 2026-12-13). They build on slice 4 in #771, after the base. This spec does not set the wheel-position list; #771 asks the owner for it. Following each tire with tread depth and pressure is Later.

## Words

French first, from #27's "French vocabulary" decision (2026-08-17), now in `CONTEXT.md`: **Article** (en: part), **Magasin** (en: store), **Réception** (en: receipt), **Sortie** (en: issue), **Retour** (en: return), **Ajustement** (en: adjustment), **Inventaire** (en: count; the counting act only, never the module's name). The module is called **Stock** in both languages. Code uses `inventory_item`, `stock_location`, `stock_movement`, as ARCHITECTURE.md §3.1 does.

## The module

- Module code **`INVENTORY`** (ARCHITECTURE.md §3.3a), labelled "Stock". It requires `ASSETS` and `FINANCE`: parts are issued to vehicles, and a receipt writes its supplier invoice in Money.
- Preset defaults: off for both presets that exist in code (`TRUCKING`, `PASSENGER_TRANSPORT`). It turns on by default for the internal-fleet preset once that preset exists in `TEMPLATE_CODES`. Until then the vendor turns it on per workspace (ADR-0005).
- Issuing to a work order shows only while `MAINTENANCE` is on; issuing straight to a vehicle works without it.
- When off: no Stock row in the sidebar, no part picker, no "Parts from the store" on a work order; stock records are kept.
- Sidebar: one row "Stock" in Daily work, after Maintenance. Page tabs: Overview (default), Parts, Movements, Counts.
- The manifest lists every command and read below; `module-manifests.test.ts` keeps it honest.

## Records

Every table carries `workspace_id`, composite tenant foreign keys, `created_by_command_id`, client-generatable UUIDs, and GRANTs to `routiq_app`. Mutable tables carry `row_version`.

### `stock_locations` (Magasin)

`id, workspace_id, branch_id, name, is_default, active, row_version`. One default "Magasin principal" per branch, created the first time a command needs it (receive, opening stock, issue, count) inside that command's transaction, and by the migration for every existing branch of a workspace that has `INVENTORY` on. Unique `(workspace_id, branch_id) WHERE is_default`. The picker hides while a branch has one magasin, which is every branch at go-live: no command creates a second one yet.

### `inventory_items` (Article)

`id, workspace_id, name, category_code (nullable, a category of a new kind `PART_CATEGORY` that slice 2 adds; Direction and Administrateur manage it like other categories), unit, minimum_quantity (nullable, unused until low-stock alerts), active, row_version`.

- `unit` is a fixed list: `PIECE, SET, LITRE, KG, METRE, PAIR`. Quantities are whole numbers of that unit: parts are counted, and oil is bought and issued in whole litres in the pilot. Fractions are Later.
- Name unique per workspace, case and accent insensitive, trimmed (`unique (workspace_id, lower(unaccent(name)))` or a normalized column). A duplicate is refused with `INVENTORY_ITEM_NAME_TAKEN`.
- Deactivated, never deleted. An inactive part is not offered in pickers, keeps its history, and can be reactivated.

### `stock_movements`

The quantity and value ledger. Append-only: no UPDATE or DELETE grant.

`id, workspace_id, movement_number (from `number_counters`, as work orders),  kind, item_id, location_id, quantity (signed, whole), value_minor (signed bigint XAF), currency, economic_date, flags (text[]), reverses_movement_id, financial_entry_id (nullable: a movement worth 0 has none), asset_id, work_order_id, reason_code, reason_text, warranty_*, party_id, supplier_name, created_by_command_id, created_at`.

- `kind`: `RECEIPT`, `RECEIPT_REVERSAL`, `ISSUE`, `RETURN`, `ADJUSTMENT`.
- Signs: receipts, returns and found stock are positive; issues, receipt reversals and shrinkage are negative. A bucket's balance is the sum of its movements.
- `flags`: `NEGATIVE_BALANCE` when an issue or a receipt's reversal took the quantity below zero.
- An opening receipt is a `RECEIPT` with `reason_code = 'OPENING_STOCK'`, no `financial_entry_id` and no `supplier_name` (`stock_movements_opening_ck`, migration 0059); its note is `reason_text`. No new kind or flag: the `flags` CHECK allows only `NEGATIVE_BALANCE`, and `reason_code` was free on a receipt. Reads expose `opening: true` on the receipt and on its reversal.
- A count's adjustment is written only when it is approved. The pending count lives in `stock_counts` (below), so a balance never contains an undecided figure.
- A value correction (see Arithmetic) is an `ADJUSTMENT` with quantity 0 and `reason_code = VALUE_CORRECTION`, written beside the movement that made it necessary, in the same transaction. No count and no approval stand behind it; its audit event names that movement.

### `stock_buckets`

One row per item and location: `qty_on_hand, total_value_minor, last_unit_cost_minor, row_version`. It is a cache of the movements, written by the same command in the same transaction, and checked against them by a test that sums movements. All arithmetic is the pure functions of #29 in `packages/domain/src/stock-valuation.ts`: ratio stored, never an average; an issue draws `roundHalfEven(totalValue × q / qty)`; a full issue lands on exactly 0/0; an overdraw splits into available-at-average and shortfall-at-last-cost; a recount to zero sets the value to zero; returns are cumulative-proportional against the original issue.

#### Arithmetic of a store below zero

An overdraw books the missing units at the last price, before anybody knows what they really cost. Units that arrive later settle that debt:

- **Units arriving close the shortfall first.** For `q` units arriving at `cost` on a store at `-n` units worth `V`: `covered = min(q, n)`, `booked = roundHalfEven(-V × covered / n)`, `actual = roundHalfEven(cost × covered / q)`, and the store's value is corrected by `booked − actual`. The units left on the shelf keep their share of what was paid. A store that holds 0 units and still owes money (only a receipt taken back leaves that) is corrected up to 0 before the units arrive, so they keep the price they were bought at. This holds for a receipt, a delivery on a purchase order, opening stock, a transfer's arrival and a return.
- **Units on hand are never worth less than 0.** After any operation that leaves units with a value below zero, the store is corrected up to 0. A bucket left that way by an older entry is repaired by its next movement, whichever it is.
- **A count of a store at or below zero** is worth what was counted at the last unit cost, never below 0. `last_unit_cost_minor` is never stored below zero.
- **Known limit: a receipt taken back does not reopen the shortfall it closed.** When a receipt recorded by mistake closed a shortfall and other units arrived before it is taken back, the units left are worth too little (or too much, when the mistaken price was the lower one) by the correction it had caused: 3 short at 100, 10 received by mistake at 500, 20 really received at 100, then the mistake taken back leaves 17 units worth 500 instead of 1 700. The quantity is right, and the difference stays with the branch.
- **The correction is its own movement** (above), so each movement keeps its exact quantity and value and the bucket stays their sum. A correction of 0 writes nothing. A cost already posted on a vehicle never changes: the difference is the branch's.

| Before | Then | Correction | After |
|---|---|---|---|
| 1 at 150 000, 6 taken out: -5 units, -750 000 | 6 received at 120 000 | +150 000 | 1 unit, 120 000 |
| 3 taken out of a new article: -3 units, 0 | opening stock of 10 at 5 000 | -15 000 | 7 units, 35 000 |
| a receipt taken back: 0 units, -500 | 5 received at 100 | +500 | 5 units, 500 |

Why weighted average (for the future ADR; decided on #27 and #29, not reopened). A workshop store refills the same filter at different prices and does not track which box a part came from. Weighted average needs no lot tracking, gives one price per part per store that a Technicien can read, and moves smoothly when prices change. It gives up: FIFO's matching of the oldest price to the oldest stock (closer to real cost when prices rise fast), specific identification for expensive serialised parts (Later with batch and serial numbers), and last-cost's simplicity. The rounding of a non-integer average is handled by storing the ratio and drawing whole-issue costs, so no franc is lost or invented.

### `stock_counts`

`id, workspace_id, item_id, location_id, counted_quantity, system_quantity (at count time), bucket_row_version (the balance's `row_version` at count time; #843, migration 0060), reason_code, reason_text, status (SUBMITTED, APPROVED, REJECTED), counted_by_principal_id, decided_by_principal_id, decided_at, rejected_reason, adjustment_movement_id, row_version, created_by_command_id`.

## Commands

All go through `registerCommand`, each with a catalog approval default and an offline-queueability declaration. Facts (receive, issue, return, count) are offline-queueable; decisions (approve and reject a count) are not (ARCHITECTURE.md §6).

| Command | Who (roles-and-access.md) | Approval | What it writes |
|---|---|---|---|
| `create-inventory-item.v1` | Direction, Administrateur, Technicien | Auto | One article. Technicien may create from the receipt, opening stock and count forms (#753). The issue and transfer forms offer no new item: the store would hold none of it. |
| `update-inventory-item.v1` | Direction, Administrateur | Auto | Name, category, unit (only while the part has no movement), minimum, active. Plain edit with audit (ADR-0008). |
| `receive-stock.v2` | Direction, Administrateur, Technicien | Auto for the stock; the invoice follows record-expense's rules | A `RECEIPT` movement, the bucket, and one expense entry (below), from a supplier picked from the list (#754). v1, with the supplier as typed text, still works. |
| `reverse-stock-receipt.v1` | Direction, Administrateur | Auto | A `RECEIPT_REVERSAL` of the full receipt, at the receipt's own value, and the reversal of its expense entry. A receipt is reversed at most once. Allowed even when parts from it were already issued: a quantity that goes below zero warns and is flagged `NEGATIVE_BALANCE`, as an issue would be. An opening receipt is reversed the same way, at its own value, with no entry to reverse. A receipt from a purchase order is refused with `STOCK_RECEIPT_FROM_ORDER`. |
| `record-opening-stock.v1` | Direction, Administrateur | Auto | Parts already on the shelf at go-live: part, whole quantity above 0, unit price above 0, economic date, optional note; no supplier, payment method or invoice. Ensures the branch's default Magasin, writes a `RECEIPT` movement at quantity × unit price marked `reason_code = OPENING_STOCK` (the note in `reason_text`) through `receiveStock`, updates the bucket, and writes no financial entry (`financial_entry_id` null). Offline-queueable fact. |
| `issue-stock.v1` | Direction, Administrateur, Technicien | Auto | An `ISSUE` movement to a work order (and its vehicle) or to a vehicle, the bucket, and one allocation entry (below). Over the balance: warns, saves, flags `NEGATIVE_BALANCE`. |
| `return-stock.v1` | Direction, Administrateur, Technicien | Auto | A `RETURN` movement against one issue, capped at the issue's net remaining quantity, priced cumulative-proportionally; reverses that share of the allocation. |
| `count-stock.v2` | Administrateur, Technicien | Waits when it differs | A `SUBMITTED` count with the system quantity and difference; a reason is required when the difference is not zero. A matching count is stored `APPROVED` with no movement unless zero units still have a nonzero value. The server marks that count `VALUE_CORRECTION` and submits it for approval. Approval clears the value with a zero-quantity adjustment and balanced postings (#844). When the count matches and the units held have a value below zero, that value comes up to 0 at once, as a value correction, and the count is stored `APPROVED`: the shelf is as the system says, so nobody has a difference to approve. v2 carries the quantity the form showed; when the store no longer holds it, the count is refused with `STOCK_COUNT_STALE` and the quantity held now, and nothing is written. v1, without that quantity, still works. |
| `approve-stock-count.v1` | Administrateur (see Proposed 3) | Decision | The `ADJUSTMENT` movement at the current average, its allocation entry, the bucket. The counter is the count's maker, so the dispatcher's maker-checker refuses them with `MAKER_CANNOT_APPROVE`. A count the balance has moved past is refused with `STOCK_COUNT_STALE` (#843). |
| `reject-stock-count.v1` | Administrateur (see Proposed 3) | Decision | Status `REJECTED` with a reason; no movement. |

`issue-stock` to a work order accepts only an `APPROVED` order, the work in progress. A `SUBMITTED` order is not yet authorized spend, and `COMPLETION_SUBMITTED`, `COMPLETED`, `REJECTED` and `CANCELLED` orders are all refused with `WORK_ORDER_NOT_OPEN`; a part fitted after the close is issued to the vehicle. The order's vehicle is the issue's vehicle.

The count's `SUBMITTED` → `APPROVED` / `REJECTED` with maker ≠ approver is the generic pattern audited in #30 (approval rules, `evaluateApproval`, maker-checker, a queue read). It is the same machinery #26 (transfer submit → confirm) reuses later; nothing here is specific to stock.

Reason codes for a count: `DAMAGED`, `LOST`, `FOUND`, `ENTRY_ERROR`, `OTHER` (text required for `OTHER`).

## How money moves

One canonical cost per economic fact, and the vehicle shows a part's cost once (#758):

- Manual expenses cannot use `STOCK_PURCHASE` or `STOCK_ADJUSTMENT`. A pending edit may keep a Stock category but cannot switch into or out of one. The server refuses a switch with `VALIDATION_FAILED` on `categoryCode`.
- **Receipt.** `receive-stock` writes one EXPENSE entry in Money in the same transaction: category `STOCK_PURCHASE` ("Achats pour le magasin"), the receiving branch, no vehicle, the supplier as `counterparty_name`, amount = quantity × unit price, payment method from the form. It follows record-expense's approval rules: above the band it waits in Money's approval queue like any expense (owner, 2026-10-08). The stock is in the store either way: a part that arrived has arrived (§6 facts). Rejecting the expense leaves the receipt; reversing the receipt reverses both.
- **Opening stock.** `record-opening-stock` writes nothing in Money: those parts were paid for before ROUTIQ. The store's value rises by quantity × unit price; no entry, no posting.
- **Issue.** `issue-stock` writes one allocation entry with two postings of the issue's cost: `+cost` on the vehicle (and work order) in category `PARTS` ("Pièces"), and `−cost` on the branch, no vehicle, in `STOCK_PURCHASE`. Company totals do not change (the money was spent at the receipt); the vehicle's Money shows the part once, at the store's average; Company Costs show only what is still in the store. The vehicle's Money shows the vehicle posting as "Pièces du magasin" with the part and quantity. An issue of opening stock posts the same pair (+cost on the vehicle in `PARTS`, −cost on the branch in `STOCK_PURCHASE`), so company totals still do not change: that money was spent before ROUTIQ. While opening stock is being used, `STOCK_PURCHASE` can therefore go below zero for a period; that negative is the value of opening parts that left the store.
- **Return.** One allocation entry reversing its share: `−share` on the vehicle (and work order) in `PARTS`, `+share` on the branch in `STOCK_PURCHASE`.
- **Adjustment.** On approval, one allocation entry: `−valueDelta` on the branch in `STOCK_ADJUSTMENT` ("Écarts d'inventaire") and `+valueDelta` on the branch in `STOCK_PURCHASE`, with `valueDelta` signed (shrinkage negative in stock, so `STOCK_ADJUSTMENT` carries a positive cost; found stock the reverse). Shrinkage is a visible company cost and found stock reduces it.
- **Value correction.** The same two postings, with the correction as `valueDelta`, on the date of the movement it accompanies. Company totals do not change, and no posting carries a vehicle.
- **Period lock** applies to all of these postings, exactly as for expenses (`resolvePostingPeriod`): a movement dated in a locked month posts to the open current month as a late posting, and when the current month is itself locked the command is refused with `PERIOD_LOCKED`. A stock fact captured offline that replays into a locked current month is refused the same way an expense is today; an outbox deferral is the outbox's work (§6), not this module's.

### The allocation entry

`financial_entries` today forbids an amount of 0 (`financial_entries_amount_nonzero_ck`, migration 0010) and treats postings as indexing copies of the entry. Slice 4 adds what an allocation needs, in its own migration:

- A column `entry_kind text NOT NULL DEFAULT 'ORDINARY'` with values `ORDINARY`, `ALLOCATION`. The amount CHECK becomes `amount_minor <> 0 OR entry_kind = 'ALLOCATION'`, and a new CHECK keeps `amount_minor = 0` for every allocation.
- An allocation entry is `direction = EXPENSE`, `payment_method = OTHER` (no money moves), `category_id` = the category of its first posting (`PARTS` for an issue or return, `STOCK_ADJUSTMENT` for an adjustment), `status = POSTED` at once (no approval: the decision was the receipt's or the count's, and a value correction decides nothing), and takes an entry number from the branch's counter like any entry.
- Its postings may carry a category different from the entry's. That is allowed only for allocation entries; ordinary entries keep postings as copies.
- Reads that list entries (Money's entry list, the approval queue, exports, the entry count on Home) filter `entry_kind = 'ORDINARY'`. Reads that sum postings (vehicle Money, Profit / Loss, Company Costs, per-category totals) include allocation postings, which is how the vehicle sees its parts and Company Costs see the store's remaining value. Slice 4's tests assert both sides on each of those reads.

A movement whose value is 0 writes no allocation entry: an issue or return of a part with no value and no last cost, and an adjustment whose `valueDelta` is 0. The movement and the bucket are written, `financial_entry_id` stays null, and `financial_postings_amount_nonzero_ck` stays as it is. Likewise a receipt's unit price must be above 0 (`receive-stock` refuses 0 with `VALIDATION_FAILED`): a free part is entered by a count.

**Proposed 1 (owner to confirm):** the allocation entry (amount 0, two signed postings) is how a part's cost moves from the store to a vehicle without counting it twice. The alternative, no expense at receipt and an expense at issue, would contradict the 2026-10-08 decision that the supplier invoice is an expense in Money.

## Reads

Every read declares module `INVENTORY`, its roles, and branch scope (a caller sees the magasins of the branches in their scope). Lists use `listQuery`/`listResponse` with keyset cursors.

| Read | Who | Shows |
|---|---|---|
| `GET /v1/inventory-items?q=` | every role with Stock work | Search by name as you type (accent and case insensitive, prefix and word match), active only unless `includeInactive`; quantity on hand per magasin. |
| `GET /v1/inventory-items/:itemId` | same | The part, on hand per magasin, average price and value for roles that see value. |
| `GET /v1/stock/movements/:movementId` | same | One movement: a receipt with its invoice entry, evidence and warranty; an issue with its work order and vehicle; a count with its decision (#757 "each row opens the receipt"). Slice 3. |
| `GET /v1/stock/movements` | same | Every movement of the store, newest first, filterable by kind and part: the Movements tab. Slice 5. |
| `GET /v1/inventory-items/:itemId/movements` | same | Every movement, newest first: receipts with date, supplier, quantity, unit price, total, warranty end; opening receipts as "Opening stock" / "Stock d'ouverture" with no supplier or invoice (price and total for the value roles only); issues with work order and vehicle; counts with reason, counter and approver; a value correction no count made as "Value corrected" / "Valeur corrigée" with its amount for the value roles, left out when only counts are asked for; reversed rows marked, originals kept (#757). |
| `GET /v1/stock/summary` | Direction, Administrateur, Finance | Store value, part count, negative-balance count, counts waiting (#760). |
| `GET /v1/stock/levels` | same, quantities for Technicien | Parts list with quantity, average price and value; the total equals the sum of the rows to the franc and says when it includes flagged parts. |
| `GET /v1/stock/counts?status=&stale=` | Direction, Administrateur, Technicien | Every count, newest first, with system and counted quantity, the quantity on hand now, and `stale` (#843). A waiting count reads "To approve", or "To count again" when `stale`, on every screen, filter and Excel file; `stale=` parts the two. |

**Proposed 2 (owner to confirm):** value (average price, value, store total) is shown to Direction, Administrateur and Finance. Technicien sees quantities only. Caissier and Chauffeur have no Stock access.

**Recount after a stock movement (#843, decided 2026-12-17).** If stock moves before approval, reject the old count and count again. `count-stock` records the balance's `row_version` beside the system quantity, under the balance's lock. `approve-stock-count` locks the balance and, before writing anything, refuses with `STOCK_COUNT_STALE` (409) when the version has changed since the count, even when the moves net to zero. Nothing is written and the count stays `SUBMITTED`; it can be rejected, and someone counts again. Counts made before migration 0060 have no recorded version and are refused the same way (no backfill: no record proves the balance did not move since). A fresh approval therefore always moves the store by exactly `counted − system`. `GET /v1/stock/counts` returns a `stale` flag computed by the same check (`false` once decided), and the Approve dialog blocks approval and offers Reject. A movement between the opening of the form and its sending is caught by `count-stock.v2`, which compares the quantity the form showed. Once a count is typed, the form keeps the quantity it showed until the server refuses it, so a background read never changes the difference a reason was given for. Gap kept: moves that net to zero in that time are not seen, and an offline count's version is taken when the server receives it, not when the shelf was counted.

**Proposed 3 (owner to confirm, #759 open point):** a count made by an Administrateur is approved by another Administrateur or by Direction. Direction approves only in that case; the counter never approves their own count.

## Warranty fields on a receipt (#757)

Optional on `receive-stock`: `warrantyStartDate`, `warrantyEndDate`, `warrantyKmLimit`, and evidence through `sourceArtifactIds`, the same fields as vehicle warranties. The warranty's supplier is the receipt's supplier. A receipt with an end date shows it on the receipt and on the part's history row. No warranty notices (not one of the six notification events).

## Supplier

The receipt's supplier is picked from the supplier list (#754, ADR-0016): `receive-stock` v2 takes `supplierId`, required, and the form creates a missing supplier in place, as a parts seller. The movement and the invoice both store the supplier (`party_id`) and its name at that moment, so renaming a supplier leaves old receipts as they were, and a reversal keeps the receipt's supplier. A deactivated supplier, another workspace's or a party that is not a supplier is refused with `REFERENCE_NOT_FOUND`. v1 still takes the supplier as typed text; its receipts keep that text with no supplier behind it, never matched by name.

## Forms (apps/web/AGENTS.md paved paths)

- **Part picker** (#753): a combobox that searches `/v1/inventory-items?q=` as you type and offers "Créer l'article « … »" when nothing matches; creating opens a small inline form (name prefilled, unit, category) and returns to the form with the new part selected, without leaving it. Used by receive, opening stock and count; issue and transfer orders use the same picker without the create offer.
- **Record opening stock** (Direction, Administrateur): part (the picker, with inline create), quantity, unit price, the store value shown, date, optional note. No supplier, payment or invoice; the form says nothing is written in Money.
- **Receive parts**: part, quantity, unit price, total shown, date, supplier, payment method, invoice photo, "More details" for warranty. One part per receipt at go-live; a multi-line delivery is several receipts.
- **Issue parts**: from a work order ("Pièces du magasin") or a vehicle page; part, quantity, date; shows the balance and warns when the issue goes below it. Saved, it says what is left in the store.
- **Cancel a receipt**: says before sending when fewer units remain in the store than the receipt brought in, and to receive again what did arrive before counting (a count first would add those items twice), and warns afterwards like an issue when the store went below zero.
- **Count**: part and counted quantity first. The system quantity and the difference appear only once a number is typed, so the shelf is counted and not copied; a difference needs a reason. When the store moved in the meantime, the form keeps the number typed and clears its reason, shows the new quantity and asks for another count; nothing is sent while the store's quantity is unknown. Admins see "Counts waiting" with approve and reject.
- Phone 390 and desktop 1440; fr and en strings; no sentence concatenation.

## Slices and build order

Each slice is one PR into `develop`, with the acceptance of its issue. Migrations, schema and contract snapshots put every slice from 2 on on the owner's merge path.

| # | Slice | Issue | Depends on |
|---|---|---|---|
| 1 | Valuation arithmetic in `packages/domain` (pure functions of #29, exhaustive tests) | #32 | none |
| 2 | Module `INVENTORY`, magasins, articles, `create-inventory-item`, `update-inventory-item`, search read, Parts tab, part picker with inline create | #753 | none |
| 3 | `receive-stock`, `reverse-stock-receipt`, movements, buckets, the receipt expense, part history (Receipts), one movement's detail, warranty fields | #757 | 1, 2 |
| 4 | `issue-stock`, `return-stock`, the allocation entry (`entry_kind`, CHECK change, list filters), "Pièces du magasin" on the work order and vehicle | #758 | 3 |
| 5 | Stock Overview: store value, levels with value, negative flags; Movements tab | #760 | 4 |
| 6 | `count-stock`, approve and reject, adjustment allocation entries, Counts tab | #759 | 4 (the allocation entry) |

Slices 5 and 6 can run in parallel after 4. Slice 1 is tracked on #32 itself; slice 2 adds the module and parts for #753.

## Acceptance restated where the spec changes an issue

- #753's first line ("on the receipt form, typing fil…") is met by the part picker; slice 2 proves it on the Parts tab's search and on the picker in the create flow, and slice 3 proves it on the receipt form.
- #757's "supplier is picked from the supplier list" is met by `receive-stock` v2 (#754); receipts recorded before it show the typed supplier.
- #760's role line follows Proposed 2.
