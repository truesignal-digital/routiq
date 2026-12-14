# Stock base: spec and slices

Spec for issue #32 (map #27, roadmap #36, scope ADR-0014). It gathers every decision already taken on #27, #29, #30 and the owner's decisions of 2026-10-08 and 2026-12-13, and settles what they left to the spec: the module, the tables, the command names, how money moves, which roles read value, and which slices make the go-live Stock base. Nothing decided earlier is reopened. Three points below are marked **Proposed (owner to confirm)**; they are built as written unless the owner says otherwise.

## What the go-live Stock base is

A workshop store that a Technicien runs from a phone:

1. Create a part, or find it as you type (#753).
2. Receive parts into the store, with the supplier invoice recorded in Money (#757).
3. Issue parts to a work order or a vehicle; the vehicle's cost shows them once (#758).
4. See the value of the store and of each part (#760).
5. Count a part; an Administrateur approves the adjustment (#759).

All five are inside the go-live gate. Purchase orders, transfers between stores, reservations, batch and serial numbers, barcodes, low-stock alerts and fuel tanks are Later (ARCHITECTURE.md §13 #13 as amended by #29).

## Words

French first, from `CONTEXT.md`: **Article** (en: part), **Magasin** (en: store), **Réception** (en: receipt), **Sortie** (en: issue), **Retour** (en: return), **Ajustement** (en: adjustment), **Inventaire** (en: count; the counting act only, never the module's name). The module is called **Stock** in both languages. Code uses `inventory_item`, `stock_location`, `stock_movement`, as ARCHITECTURE.md §3.1 does.

## The module

- Module code **`INVENTORY`** (ARCHITECTURE.md §3.3a), labelled "Stock". It requires `ASSETS` and `FINANCE`: parts are issued to vehicles, and a receipt writes its supplier invoice in Money.
- Preset defaults: on for the internal-fleet preset, off for trucking and bus. The vendor turns it on for a workspace (ADR-0005).
- Issuing to a work order shows only while `MAINTENANCE` is on; issuing straight to a vehicle works without it.
- When off: no Stock row in the sidebar, no part picker, no "Parts from the store" on a work order; stock records are kept.
- Sidebar: one row "Stock" in Daily work, after Maintenance. Page tabs: Overview (default), Parts, Movements, Counts.
- The manifest lists every command and read below; `module-manifests.test.ts` keeps it honest.

## Records

Every table carries `workspace_id`, composite tenant foreign keys, `created_by_command_id`, client-generatable UUIDs, and GRANTs to `routiq_app`. Mutable tables carry `row_version`.

### `stock_locations` (Magasin)

`id, workspace_id, branch_id, name, is_default, active, row_version`. One default "Magasin principal" per branch, created the first time a command needs it (receive, issue, count) inside that command's transaction, and by the migration for every existing branch of a workspace that has `INVENTORY` on. Unique `(workspace_id, branch_id) WHERE is_default`. The picker hides while a branch has one magasin, which is every branch at go-live: no command creates a second one yet.

### `inventory_items` (Article)

`id, workspace_id, name, category_id (nullable, a category of kind PART), unit, minimum_quantity (nullable, unused until low-stock alerts), active, row_version`.

- `unit` is a fixed list: `PIECE, SET, LITRE, KG, METRE, PAIR`. Quantities are whole numbers of that unit: parts are counted, and oil is bought and issued in whole litres in the pilot. Fractions are Later.
- Name unique per workspace, case and accent insensitive, trimmed (`unique (workspace_id, lower(unaccent(name)))` or a normalized column). A duplicate is refused with `INVENTORY_ITEM_NAME_TAKEN`.
- Deactivated, never deleted. An inactive part is not offered in pickers, keeps its history, and can be reactivated.

### `stock_movements`

The quantity and value ledger. Append-only: no UPDATE or DELETE grant.

`id, workspace_id, movement_number, kind, item_id, location_id, quantity (signed, whole), value_minor (signed bigint XAF), currency, economic_date, flags (text[]), reverses_movement_id, financial_entry_id, asset_id, work_order_id, reason_code, reason_text, warranty_*, supplier_name, created_by_command_id, created_at`.

- `kind`: `RECEIPT`, `RECEIPT_REVERSAL`, `ISSUE`, `RETURN`, `ADJUSTMENT`.
- Signs: receipts, returns and found stock are positive; issues, receipt reversals and shrinkage are negative. A bucket's balance is the sum of its movements.
- `flags`: `NEGATIVE_BALANCE` when an issue took the balance below zero.
- An adjustment is written only when it is approved. The pending count lives in `stock_counts` (below), so a balance never contains an undecided figure.

### `stock_buckets`

One row per item and location: `qty_on_hand, total_value_minor, last_unit_cost_minor, row_version`. It is a cache of the movements, written by the same command in the same transaction, and checked against them by a test that sums movements. All arithmetic is the pure functions of #29 in `packages/domain/src/stock-valuation.ts`: ratio stored, never an average; an issue draws `roundHalfEven(totalValue × q / qty)`; a full issue lands on exactly 0/0; an overdraw splits into available-at-average and shortfall-at-last-cost; a recount to zero sets the value to zero; returns are cumulative-proportional against the original issue.

### `stock_counts`

`id, workspace_id, item_id, location_id, counted_quantity, system_quantity (at count time), reason_code, reason_text, status (SUBMITTED, APPROVED, REJECTED), counted_by_principal_id, decided_by_principal_id, decided_at, rejected_reason, adjustment_movement_id, row_version, created_by_command_id`.

## Commands

All go through `registerCommand`, each with a catalog approval default and an offline-queueability declaration. Facts (receive, issue, return, count) are offline-queueable; decisions (approve and reject a count) are not (ARCHITECTURE.md §6).

| Command | Who (roles-and-access.md) | Approval | What it writes |
|---|---|---|---|
| `create-inventory-item.v1` | Direction, Administrateur, Technicien | Auto | One article. Technicien may create from the receipt, issue and count forms (#753). |
| `update-inventory-item.v1` | Direction, Administrateur | Auto | Name, category, unit (only while the part has no movement), minimum, active. Plain edit with audit (ADR-0008). |
| `receive-stock.v1` | Direction, Administrateur, Technicien | Auto for the stock; the invoice follows record-expense's rules | A `RECEIPT` movement, the bucket, and one expense entry (below). |
| `reverse-stock-receipt.v1` | Direction, Administrateur | Auto | A `RECEIPT_REVERSAL` of the full receipt, at the receipt's own value, and the reversal of its expense entry. A receipt is reversed at most once. Allowed even when parts from it were already issued: a balance that goes below zero is flagged `NEGATIVE_BALANCE`, as an issue would be. |
| `issue-stock.v1` | Direction, Administrateur, Technicien | Auto | An `ISSUE` movement to a work order (and its vehicle) or to a vehicle, the bucket, and one allocation entry (below). Over the balance: warns, saves, flags `NEGATIVE_BALANCE`. |
| `return-stock.v1` | Direction, Administrateur, Technicien | Auto | A `RETURN` movement against one issue, capped at the issue's net remaining quantity, priced cumulative-proportionally; reverses that share of the allocation. |
| `count-stock.v1` | Administrateur, Technicien | Always waits | A `SUBMITTED` count with the system quantity and difference; a reason is required when the difference is not zero. A count equal to the system needs no approval and is stored `APPROVED` with no movement. |
| `approve-stock-count.v1` | Administrateur (see Proposed 2) | Decision | The `ADJUSTMENT` movement at the current average, its value entry, the bucket. Refused for the counter (`APPROVER_IS_MAKER`). |
| `reject-stock-count.v1` | Administrateur (see Proposed 2) | Decision | Status `REJECTED` with a reason; no movement. |

The issue numbers its rows (`movement_number`) from `number_counters`, as work orders do.

Reason codes for a count: `DAMAGED`, `LOST`, `FOUND`, `ENTRY_ERROR`, `OTHER` (text required for `OTHER`).

## How money moves

One canonical cost per economic fact, and the vehicle shows a part's cost once (#758):

- **Receipt.** `receive-stock` writes one EXPENSE entry in Money in the same transaction: category `STOCK_PURCHASE` ("Achats pour le magasin"), the receiving branch, no vehicle, the supplier as `counterparty_name`, amount = quantity × unit price, payment method from the form. It follows record-expense's approval rules: above the band it waits in Money's approval queue like any expense (owner, 2026-10-08). The stock is in the store either way: a part that arrived has arrived (§6 facts). Rejecting the expense leaves the receipt; reversing the receipt reverses both.
- **Issue.** `issue-stock` writes one allocation entry, amount 0, with two postings of the issue's cost: `+cost` on the vehicle (and work order) in category `PARTS` ("Pièces"), and `−cost` on the branch, no vehicle, in `STOCK_PURCHASE`. Company totals do not change (the money was spent at the receipt); the vehicle's Money shows the part once, at the store's average; Company Costs show only what is still in the store. Postings sum exactly to their entry (0). Lists of entries hide allocation entries; the vehicle's Money shows the vehicle posting as "Pièces du magasin" with the part and quantity.
- **Return.** Reverses its share: `−share` on the vehicle, `+share` on the store.
- **Adjustment.** On approval, one allocation entry of the signed value difference, on the branch in `STOCK_ADJUSTMENT` ("Écarts d'inventaire") against `STOCK_PURCHASE`, so shrinkage is a visible company cost and found stock reduces it.
- Period lock applies to all of these postings (ARCHITECTURE.md §4): a movement in a locked period posts to the open period as a late posting.

**Proposed 1 (owner to confirm):** the allocation entry (amount 0, two signed postings) is how a part's cost moves from the store to a vehicle without counting it twice. The alternative, no expense at receipt and an expense at issue, would contradict the 2026-10-08 decision that the supplier invoice is an expense in Money.

## Reads

Every read declares module `INVENTORY`, its roles, and branch scope (a caller sees the magasins of the branches in their scope). Lists use `listQuery`/`listResponse` with keyset cursors.

| Read | Who | Shows |
|---|---|---|
| `GET /v1/inventory-items?q=` | every role with Stock work | Search by name as you type (accent and case insensitive, prefix and word match), active only unless `includeInactive`; quantity on hand per magasin. |
| `GET /v1/inventory-items/:itemId` | same | The part, on hand per magasin, average price and value for roles that see value. |
| `GET /v1/inventory-items/:itemId/movements` | same | Every movement, newest first: receipts with date, supplier, quantity, unit price, total, warranty end; issues with work order and vehicle; counts with reason, counter and approver; reversed rows marked, originals kept (#757). |
| `GET /v1/stock/summary` | Direction, Administrateur, Finance | Store value, part count, negative-balance count, counts waiting (#760). |
| `GET /v1/stock/levels` | same, quantities for Technicien | Parts list with quantity, average price and value; the total equals the sum of the rows to the franc and says when it includes flagged parts. |
| `GET /v1/stock/counts?status=` | Administrateur, Technicien | Counts waiting, with system and counted quantity. |

**Proposed 2 (owner to confirm):** value (average price, value, store total) is shown to Direction, Administrateur and Finance. Technicien sees quantities only. Caissier and Chauffeur have no Stock access.

**Proposed 3 (owner to confirm, #759 open point):** a count made by an Administrateur is approved by another Administrateur or by Direction. Direction approves only in that case; the counter never approves their own count.

## Warranty fields on a receipt (#757)

Optional on `receive-stock`: `warrantyStartDate`, `warrantyEndDate`, `warrantyKmLimit`, and evidence through `sourceArtifactIds`, the same fields as vehicle warranties. The warranty's supplier is the receipt's supplier. A receipt with an end date shows it on the receipt and on the part's history row. No warranty notices (not one of the six notification events).

## Supplier

At go-live the receipt takes the supplier as text, the way expenses do today (`counterparty_name`). When the supplier list (#754) lands, `receive-stock` gains an optional `supplierId` (a widening; no new version) and the form picks from the list. Old receipts keep their typed text.

## Forms (apps/web/AGENTS.md paved paths)

- **Part picker** (#753): a combobox that searches `/v1/inventory-items?q=` as you type and offers "Créer l'article « … »" when nothing matches; creating opens a small inline form (name prefilled, unit, category) and returns to the form with the new part selected, without leaving it. Used by receive, issue and count.
- **Receive parts**: part, quantity, unit price, total shown, date, supplier, payment method, invoice photo, "More details" for warranty. One part per receipt at go-live; a multi-line delivery is several receipts.
- **Issue parts**: from a work order ("Pièces du magasin") or a vehicle page; part, quantity, date; shows the balance and warns when the issue goes below it.
- **Count**: part, system quantity shown, counted quantity, difference, reason. Admins see "Counts waiting" with approve and reject.
- Phone 390 and desktop 1440; fr and en strings; no sentence concatenation.

## Slices and build order

Each slice is one PR into `develop`, with the acceptance of its issue. Migrations, schema and contract snapshots put every slice from 2 on on the owner's merge path.

| # | Slice | Issue | Depends on |
|---|---|---|---|
| 1 | Valuation arithmetic in `packages/domain` (pure functions of #29, exhaustive tests) | #32 | none |
| 2 | Module `INVENTORY`, magasins, articles, `create-inventory-item`, `update-inventory-item`, search read, Parts tab, part picker with inline create | #753 | none |
| 3 | `receive-stock`, `reverse-stock-receipt`, movements, buckets, the receipt expense, part history (Receipts), warranty fields | #757 | 1, 2 |
| 4 | `issue-stock`, `return-stock`, allocation entries, "Pièces du magasin" on the work order and vehicle | #758 | 3 |
| 5 | Stock Overview: store value, levels with value, negative flags | #760 | 4 |
| 6 | `count-stock`, approve and reject, adjustment entries, Counts tab | #759 | 3 |

Slices 5 and 6 can run in parallel after 4 and 3.

## Acceptance restated where the spec changes an issue

- #753's first line ("on the receipt form, typing fil…") is met by the part picker; slice 2 proves it on the Parts tab's search and on the picker in the create flow, and slice 3 proves it on the receipt form.
- #757's "supplier is picked from the supplier list" is met with #754; until then the receipt shows the typed supplier.
- #760's role line follows Proposed 2.
