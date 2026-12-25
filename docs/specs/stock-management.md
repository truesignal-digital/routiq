# Stock management in ROUTIQ

Product specification · 18 December 2026 · decisions 3 to 6 added 20 December 2026

A technician can order parts for the store, share an approved order with a supplier and record what arrives. A store can also get parts from another store. Once parts are on the shelf, the same rules cover issues to vehicles, returns and counts, however the parts arrived.

**Current** describes the [Stock base](stock.md). **Agreed** describes the direction for purchasing. **Proposed** describes how the remaining pieces could work together. **Recommended** means decided by delegation on 20 December 2026, and the owner can overturn it. **Decided** means the owner answered it on 22 December 2026; see [Owner decisions](#owner-decisions). The pilot still uses direct receipts. This specification does not change the [go-live scope](../adr/0014-the-team-request-list-is-scope.md).

[Worked example](#one-purchase-from-order-to-vehicle) · [Catalogue and stores](#catalogue-and-stores) · [Purchasing](#purchase-orders) · [Receiving](#receiving-and-money) · [Transfers](#transfer-orders) · [Stock control](#stock-control) · [Access](#people-and-branch-access) · [First release](#what-ships-first) · [Open decisions](#open-decisions)

## One purchase from order to vehicle

**The rule to remember.** Approval authorizes spending. Receipt changes stock. An invoice records the supplier's charge. A payment settles it. An issue allocates cost to a vehicle. Each event has its own date, responsible person and evidence.

**Illustrative workflow.** Douala starts with no stock of the three parts below. A technician creates PO-0042 for Garage Akwa, without a maintenance work order. The company approves the order once. The technician sends the approved copy to the supplier.

| Part | Ordered | Unit price | Line total | First delivery | Still expected |
|---|---:|---:|---:|---:|---:|
| Oil filters | 20 | 5 000 FCFA | 100 000 FCFA | 20 | 0 |
| Brake pad sets | 10 | 25 000 FCFA | 250 000 FCFA | 6 | 4 |
| Tires | 8 | 150 000 FCFA | 1 200 000 FCFA | 4 | 4 |
| **Total authorized** | | | **1 550 000 FCFA** | | |

The first delivery is worth **850 000 FCFA**. It enters the store at the order prices and writes no expense. The supplier invoices that amount, and the invoice is the expense. The company has paid **750 000 FCFA**, including any deposit. Payments settle the order's invoices oldest first. The order must answer three different questions.

| Question | Answer | Where to check |
|---|---:|---|
| What has the supplier yet to deliver? | Four brake pad sets and four tires worth 700 000 FCFA | Order lines and receipts |
| How much of the recorded invoice is unpaid? | 100 000 FCFA | Money → supplier invoice |
| How much more can be paid against the order? | 800 000 FCFA | Authorized total less payments |

Calling all three figures “outstanding” would make it easy to pay for goods that have not been invoiced. Show the quantities awaiting delivery and label each financial amount explicitly.

The second delivery and invoice cover the remaining **700 000 FCFA**. Finance verifies both invoices against the same order. A further **800 000 FCFA** settles them. The company has recorded **one purchase worth 1 550 000 FCFA** across two invoices. Neither delivery nor payment adds another expense. The order is now [complete](#when-an-order-is-complete): every line is received and invoiced, and nothing is to be refunded. Nobody closes it.

**If the invoice price differs (Decided).** Suppose the last 4 brake pad sets entered the store at 25 000 FCFA, and Garage Akwa then asks 27 000 FCFA for them. A revision with the higher price waits for review and is approved. By the time the invoice arrives, the workshop has issued pad sets and the store holds 3. The invoice bills the 4 sets of the second delivery at 27 000 FCFA, 108 000 FCFA in all. That is 8 000 FCFA more than they entered stock at.

| Where the 8 000 FCFA goes | Amount | Why |
|---|---:|---|
| Store value of brake pad sets | +6 000 FCFA | 3 sets on hand × 2 000 FCFA |
| Écarts de prix d'achat, Douala | +2 000 FCFA | The 1 set the store no longer holds |
| Vehicles already served | 0 FCFA | Posted issues never change |

The 3 sets on the shelf are now worth 81 000 FCFA, or 27 000 FCFA each, and the next sets issued leave at that price. The recorded purchase becomes 1 558 000 FCFA. [Price differences](#price-differences) gives the rule.

Now follow the filters. Yaoundé starts with none. Douala sends six to Yaoundé on transfer TO-0012. The workshop takes two for a vehicle, fits one and returns the other unused.

| Event | Douala | In transit | Yaoundé | Net issued | Company stock value, filters only |
|---|---:|---:|---:|---:|---:|
| Receive 20 | 20 | 0 | 0 | 0 | 100 000 FCFA |
| Dispatch 6 | 14 | 6 | 0 | 0 | 100 000 FCFA |
| Confirm 6 | 14 | 0 | 6 | 0 | 100 000 FCFA |
| Issue 2 | 14 | 0 | 4 | 2 | 90 000 FCFA |
| Return 1 unused | 14 | 0 | 5 | 1 | 95 000 FCFA |

The vehicle now carries **5 000 FCFA** of filter cost. The company still owns 19 filters. Its purchase expense has not increased. This example assumes a single purchase price. Mixed prices use the store's weighted average.

## Catalogue and stores

**Current.** Stock has one navigation entry. Its screens are Overview, Items, Movements and Counts. The English interface calls a catalogue record an *item*, the French interface an *article*. A workshop part is one such record. A company shares one catalogue across its branches. Each branch has a default store. Record parts already on the shelves as opening stock before normal operations begin. Quantities and values belong to each item and store separately.

**Recommended layout.** Douala keeps its tire cage inside its one store until a pilot company names a second physical store. Keep Stock in one place. Add Purchase orders and Transfer orders beside the existing work. Each branch has one store in this release, and no command creates a second one. Purchase orders, receipts and transfers still record the store, never only the branch, so a second store later needs no data change. The store picker is hidden when the user has one store to choose from. The Transfer orders tab is hidden when the company has one store. A company with a single store keeps the current short path. When Stock is disabled, hide its screens and actions and retain its records. The maintenance shortcut appears only when Maintenance is enabled.

**Recommended modules.** Purchase orders are their own module, PURCHASING. It needs Stock and Money and stays off until the vendor grants it. Purchase orders, order receipts, supplier returns, supplier invoices, supplier credits and the actions that record order payments belong to it. The supplier payments themselves and the invoice entries are Money records. Transfer orders belong to Stock. With PURCHASING off, its screens and actions are hidden and its records are kept. Stock received through orders stays in the store, and the orders' invoices and payments stay visible in Money. Stock and Money never depend on PURCHASING.

| Area | What someone should be able to answer |
|---|---|
| Overview | What is on hand, what is expected and what requires my action? Show values only to permitted roles. |
| Items | Which exact part is this? Where is it held? What movements explain its balance? |
| Purchase orders | What did we authorize, share, receive, get invoiced for and pay? |
| Transfer orders | What has left the source, what is on the road and what has arrived? |
| Movements | Which receipt, issue, return, transfer or adjustment changed this balance? |
| Counts | Where does the physical count differ, and who must review it? |
| Stores | What does each authorized branch hold? One store per branch in this release. |

**Agreed direction for finding parts.** Keep selections while searching for the next line. Show the unit and reference so a set of brake pads cannot be mistaken for a single pad. Add an illustration library with a category image as the fallback. A real photograph belongs to the specific catalogue record. Keep invoice and payment evidence separate.

**Proposed search details.** Extend today's accent-insensitive name search with reference, brand, compatible vehicle and specification. For example, “Hilux oil filter” can return two filters. The engine specification and reference distinguish them. The same illustrated picker can serve purchases and transfers. Compatibility suggestions depend on recorded fitment data. The illustration alone cannot verify fitment. Today's catalogue requires distinct names. Before allowing identical display names, define how references and variants distinguish two records.

## Purchase orders

### Create and approve

**Agreed.** Start directly in Stock. The requester prepares the purchase order, including the supplier, destination, parts, quantities and quoted prices. There is no separate requisition. A maintenance work order can prefill a purchase order when useful. An item or supplier page could also open the same form with that selection filled in. Neither a work order nor a vehicle is required. Keep direct receiving available for purchases already made.

**Proposed order workspace.** Show the order number, supplier, receiving branch and store, requester, dates, approval state and next action. Calculate each line as quantity × unit price and add the lines in whole FCFA. Keep the quotation attached to the order. Overview, Deliveries, Payments, Documents and History give access to the related records without re-entering them.

**Recommended lifecycle.** Suppose PO-0042 is approved as revision 1 and 4 tires have arrived at 150 000 FCFA. Garage Akwa then quotes 155 000 FCFA for the tires. The technician submits revision 2 with the new price. The reviewer sees +40 000 FCFA, because revision 2 authorizes 8 × 155 000 FCFA. The order shows “Approved · change awaiting approval”. Receiving continues under revision 1 until an Administrator approves revision 2. If revision 2 is rejected, revision 1 stays in force. The 4 tires already received stay in stock at 150 000 FCFA.

| Event | What changes | Effect on stock |
|---|---|---|
| Draft | Lives on the device. The server stores no draft. | None |
| Submit | The order takes its company number. Revision 1 waits for review. | None |
| Approve or reject | Someone other than the submitter decides that revision. | None |
| Revise | Every change after submission is a new revision under the same number. | None |
| Share or mark sent | Records that the revision in force left the company. | None |
| Receive | Records the quantities accepted on each line. | Increases that store by accepted quantities only |
| Cancel | The whole order before any receipt. Afterwards, the remaining quantity, by a lowering revision. | No automatic reversal |

- Approval state is stored on each revision: submitted, approved, rejected or withdrawn, with who submitted it and who decided it. The order stores only its number, its requester and its cancellation.
- “Sent”, delivery progress, payment progress and “complete” are computed, never stored.
- The revision in force is the latest approved one. Receiving, invoicing and payment limits use it. A rejected or withdrawn revision changes nothing.
- A line has one unit price in each revision. It is the price for receipts made under that revision and the ceiling for invoices on that line.
- A revision that only lowers quantities or unit prices, or removes lines, keeps the approval. A higher unit price, a higher quantity, a new line or a new supplier waits for review.
- Any Technician, Administrator or Director with access to the destination branch can submit a revision. Lowering a quantity or removing a line cancels quantity, so [its own permission](#cancel-what-will-not-come) applies.
- The supplier can change only before the first receipt.
- At most one revision waits at a time. Its submitter can withdraw it. While it waits, the order cannot be shared.
- After a rejection, a new revision can be submitted under the same number.
- Approving a waiting revision is refused if one of its lines is now below the quantity already received. The submitter withdraws it and submits again.
- An order is “sent” once the revision in force has been shared or marked sent by hand. Receiving does not require it.
- A complete order cannot be revised upward. New goods need a new order.

Keep delivery progress (awaiting, partial, complete) separate from payment progress (unpaid, partly paid, paid). A deposit can precede a delivery. A complete delivery can still have an unpaid invoice. [When an order is complete](#when-an-order-is-complete) sets the closing rule.

### Configure thresholds

**Agreed starting rule.** A new company requires manual approval for every purchase order and every transfer order, including moves within a branch, regardless of value. Each order type keeps that rule until a Director or Administrator explicitly saves a different policy for it. Configuring purchases leaves transfers unchanged and vice versa. Neither inherits Money thresholds. Onboarding may suggest limits, but displaying or skipping those suggestions never activates them.

**Agreed.** Put purchase authorization in **Company settings → Approvals → Purchase orders**. The company can configure thresholds separately from ordinary expense rules. Directors and Administrators manage company settings. Changing a threshold does not grant its editor approval rights. The current [company settings policy](../adr/0013-administrators-change-company-settings.md) applies company-wide, even when the editor works in one branch.

**Recommended for this release.** A warranty replacement ordered at 0 FCFA still waits for an Administrator or Director. Every purchase order and transfer order waits for review, whatever its value, including 0 FCFA. Company settings → Approvals will show the purchase order and transfer rules read-only, as “Every order waits for review” (planned, not built yet). Its one editable control is “Technicians record supplier payments”, which ships with payments. That switch is a permission, not an approval limit. A revision's outcome always comes from its lines, never from the limits. Editable limits ship after transfers.

**Recommended for later limits.** A purchase order is judged on its total. A revision with an increase is judged on the order's new authorized total, never on the change alone, so splitting one increase into small revisions gains nothing. A transfer is judged on its value at the source store's weighted average when submitted. Editable limits replace the “always review” setting on the same approval rules, and each change is logged. There is no second table of limits. Order rules never read Money's thresholds.

**Proposed controls.** Offer automatic approval, approval by amount and mandatory review. Preview an order by requester and total before applying changes. Keep the previous rule, who changed it and when. Apply revised thresholds to new submissions and keep earlier decisions visible.

| Illustrative order total | Example result |
|---|---|
| Up to and including 50 000 FCFA | Automatic approval |
| 50 001 through 500 000 FCFA | Authorized Administrator |
| Above 500 000 FCFA | Director |

These amounts illustrate a configured policy. They do not apply at setup.

**Agreed default reviewers.** An Administrator or Director with the required branch access can approve a purchase or transfer order. The reviewer must be someone other than the requester, with one exception. A Director may explicitly approve their own purchase order. Record that decision in the order history. A Director's own transfer still needs a different reviewer. If no eligible reviewer is available, keep the order pending and explain why.

**Recommended reading of the reviewer rule.** Bruno submits revision 2 of an order Awa created; Awa may approve it. For a revision, “the requester” is the person who submitted that revision. Anyone else eligible can decide it, including the order's original requester. A Director approves their own purchase order through a separate action, Self-approve. The order history shows “self-approved by Director” with the name and time. Self-approval is never queued offline, and transfers have no self-approval.

### Share with the supplier

**Agreed.** A technician may share an approved purchase order within their branch access. They do not need Administration or Finance to send it again. Drafts and requests waiting for approval stay internal. Internal links still require access to the record.

**Recommended documents.** The technician downloads the PO-0042 supplier copy and sends it to Garage Akwa through WhatsApp from the phone's share sheet. Two documents ship first: the purchase order supplier copy and the [transfer note](#transfer-orders), each a PDF in the company's language. The server renders them, so they work the same on the on-premises stack with no internet. The supplier copy includes the company, order number and revision, supplier, destination, authorized lines and total, delivery instructions and agreed terms. It excludes internal notes, stock valuations, payment history and approval discussions. Sharing renders the revision in force, stores the file and records the revision, the person and the time. Only an approved revision with no revision waiting can be shared. Print, download and the share sheet all use the stored file. ROUTIQ sends no email in this release. It never records a document as delivered. A stored copy is never changed or deleted; after a later revision, earlier copies show as superseded.

**Recommended numbering.** Purchase orders and transfer orders are numbered per company, in order, at the first submit. The number never changes, and a refused submit draws no number. The printed prefix follows the company's language: BC-0042 and BT-0012 in French, PO-0042 and TO-0012 in English. From the second revision the copy prints the revision: BC-0042 rév. 2. Search finds an order by its digits or by either prefix.

Keep a record of the version issued and the actions ROUTIQ can verify. Opening a share sheet does not prove delivery. A cancelled or superseded version cannot be issued as current. A file already sent outside ROUTIQ cannot be recalled by changing its status.

### Cancel what will not come

**Recommended.** Garage Akwa has delivered 4 of the 8 tires on PO-0042 and says the other 4 will never come. A Douala Administrator chooses “Cancel remaining” with the reason “supplier out of stock”. The tire line drops to 4, and 600 000 FCFA of tires stops showing as expected.

- Remaining quantity ends only by an explicit cancellation with a reason. “Cancel remaining” is a revision that lowers the line to the quantity already received. It keeps the approval.
- Before any receipt, the requester, an Administrator or a Director with branch access may cancel the whole order or lower its quantities.
- After the first receipt, only an Administrator or Director with branch access may lower a quantity, remove a line or cancel remaining quantity. The server checks this from the revision's lines, whichever screen sent it.
- A line can never be lowered below its received quantity.
- Cancelling remaining quantity lowers the authorized total by the cancelled value. That amount can no longer be received, invoiced or paid against the order.
- A cancellation or lowering is never refused because of payments already made. Money paid above what the order still allows shows as an [amount to be refunded](#payments-on-the-order).
- Goods that arrive after their quantity was cancelled are not received against the order. They need an approved revision that restores the quantity, a new order, or a direct receipt under Money's rules.
- An approved order with open quantities and no receipt for 30 days shows “nothing received for 30 days” to the branch's Administrators and Directors. Nothing lapses by itself.

## Receiving and Money

**Current direct receipt.** The receiving person enters one item, branch, quantity, unit price, date, supplier name and payment method. The receipt updates stock and creates the linked supplier expense in Money together. Normal expense approval applies. An invoice waiting for approval does not remove goods already received. [The existing receipt rules](stock.md#how-money-moves) remain the baseline for purchases without an order.

**Order-linked receiving.** Open the order, check the receiving store and enter what physically arrived against each outstanding line. A “Receive all” shortcut fills the remaining quantities. A second receipt starts from what is still due. Each receipt identifies the receiver, date, quantities, delivery note and any exceptions. Record the payment method and reference with each payment, including deposits, cash and mobile money. A store can receive a delivery before the supplier is paid. Recording the same receipt twice after a connection failure must leave one movement per received line.

### Receive against the order

**Recommended.** The second PO-0042 delivery brings the last 4 brake pad sets and 4 tires. The receiver enters 4 on each line. The parts enter the Douala store at the prices of the revision in force, 700 000 FCFA in all, and can be fitted the same day. Money gets no expense yet. The order and Money show 700 000 FCFA “received, not invoiced” until the invoice is recorded.

- An order-linked receipt enters stock at the unit price of the revision in force when the server records it. The receipt form has no price field. A receipt queued offline is priced when it reaches the server, whatever its date.
- Each received unit keeps the value it entered stock at and the revision it was received under.
- An order-linked receipt writes no expense. The [supplier invoice](#invoices-in-money) is the only expense.
- Parts received on an order can be issued before the invoice arrives.
- The device sends explicit quantities per line. “Receive all” fills them in on the device. One receipt has at most one line per order line.
- A retry after a connection failure returns the first result and writes nothing. A second person recording the same delivery adds nothing to stock and sees that it was already received.
- Stock rises by at most what each line still expects. Anything above is kept on the receipt as not accepted, reason “more than ordered”, with a warning.
- Receiving against an order may be queued offline, as may confirming a transfer. Every other order and transfer action needs the server, including a dispatch, which is refused when it is more than the store holds.
- A queued receipt that reaches an order cancelled, completed or lowered meanwhile is kept as a record. Quantities the order no longer allows are stored as not accepted and move no stock.
- A receipt that would post into a locked current month is refused, as stock facts are today.

**Warranties.** Stock already records optional start and end dates and a distance limit on the receipt. Default the start date to physical receipt in the proposed flow. Keep different deliveries' coverage separate. A 50 000 km limit needs a link to the fitted part, vehicle and installation reading before ROUTIQ can reliably calculate expiry. Automatic tracking and claims remain outside this scope.

### Refused goods and supplier returns

**Recommended at the door.** An order for 8 tires gets a delivery of 10 tires and 2 brake pad sets nobody ordered. One tire is damaged. 7 tires enter stock, worth 1 050 000 FCFA. The damaged tire stays expected on the order. The 2 extra tires and the 2 pad sets are noted on the receipt and add nothing to the store.

- An order-linked receipt puts into stock only goods that are on the order, sound, and within the quantity still expected.
- Goods not accepted are recorded on the receipt with a quantity, a reason (damaged, wrong item, more than ordered) and an optional photo. They add no quantity and no value to the store.
- A damaged or wrong part that was not accepted stays expected on its order line. Shortages stay open the same way.
- Goods beyond the order enter stock only after an approved revision adds them, or through a direct receipt under Money's rules.
- There is no held or quarantine stock in this release. Do not silently substitute a different item or count disputed goods as available.

**Recommended supplier returns.** On another order, 20 filters were invoiced at 4 800 FCFA. Four turn out faulty and go back to the supplier at 4 800 FCFA each, 19 200 FCFA in all. Four filters are expected again. The supplier sends 4 replacements, which enter at 19 200 FCFA with no new invoice. A supplier return and the return of an unused part from a vehicle are different events.

- A supplier return takes a quantity of one order receipt line out of the store at the unit value the supplier charged: the invoice price when invoiced, otherwise the value it entered stock at.
- It takes the line's uninvoiced units first, then its invoiced units, latest invoice first.
- The returned quantity becomes expected again on its order line.
- A replacement is received as a normal receipt on that line. It refills the returned quantity at the value that quantity left at and creates no new expense.
- If the supplier gives a credit instead, Finance, an Administrator or a Director records a [quantity credit](#invoices-in-money). That quantity is then ordinary undelivered quantity: delivered and invoiced again, or cancelled by an Administrator or Director.
- Money the supplier pays back is recorded as a refund in the order's payments. When the returned units were invoiced, the credit is recorded first.
- An Administrator or Director with branch access records a supplier return. It is never queued offline.
- A part already fitted to a vehicle first comes back to the store as a return from its issue, then goes to the supplier.
- The same action with the reason “recorded by mistake” corrects a wrong order-linked receipt. A direct receipt is still taken back whole with the existing reversal, which refuses an order-linked receipt.
- Value left on an empty store after a return is cleared by the existing count value correction.

### Invoices in Money

**Agreed financial rule.** Authorize the purchase once. Finance verifies the supplier, lines, terms and cumulative invoices against the approved version. A matching invoice uses the existing authorization. Payments settle the invoice in Money. Display the resulting figures on the purchase order. Never create an expense once for the receipt and again for the same invoice or payment.

| Situation | Spending decision |
|---|---|
| Same supplier and lines, same or lower unit prices within approved quantities | Keep the authorization. Record the actual charge. |
| Several deliveries, invoices or payments within the approved terms | Keep the authorization. Check totals across all earlier records. |
| Higher unit price, additional quantity or a new item, even if the grand total still fits | Review the changed terms before accepting additional spend. |
| Changed supplier or cumulative invoices above authorization | Require renewed authorization. Suspend sharing the changed order until approved. |
| Duplicate invoice or payment | Flag it for reconciliation. Another approval would not make a duplicate valid. |
| Direct purchase with no approved order | Use the existing Money approval rules. |

The purchase order can show deposits, installments, unpaid invoices and linked proofs of payment. Payment controls follow Money permissions, even when accessed from Stock.

**Decided postings.** The first PO-0042 delivery entered the store at 850 000 FCFA and wrote no expense. Garage Akwa's invoice for 850 000 FCFA is the one expense. Money shows it as spend on its invoice date, “on account”, unpaid until payments cover it. Each supplier charge has one expense in Money. A delivery can cover part of an invoice, and an invoice can cover several deliveries. The invoice file stays with the invoice, and each payment's proof and reference stay with the payment. Direct receipts keep today's rules.

| Event | What Money records | Effect on the store |
|---|---|---|
| Order-linked receipt | One allocation: +value in STOCK_PURCHASE, −value in “received, not invoiced” (STOCK_RECEIVED_NOT_INVOICED). No expense. | Adds the quantity at the order price |
| Supplier invoice | One posted expense for the invoice total, on account, in STOCK_RECEIVED_NOT_INVOICED, with the supplier as its party | None, unless the price differs |
| Price difference | One allocation written with the invoice (see [Price differences](#price-differences)) | Changes value, not quantity |
| Supplier return | The receipt's allocation in reverse, at the return value | Removes the quantity |
| Supplier credit | A negative on-account expense against the invoice | None for a quantity credit; value only for a price credit |
| Payment or refund | A payment record with no posting | None |

- A supplier invoice is a record with a header, lines matched to order lines, and one expense entry whose payment method is “on account”. An invoice belongs to one purchase order.
- An invoice posts at once when its lines are on the revision in force, every unit is at or below its ceiling, and each line's net invoiced quantity stays at or below its ordered quantity after cancellations. Otherwise it is refused until an approved revision covers it. An invoice never waits for approval.
- An invoice line uses up the line's received units that are not yet invoiced and not returned, oldest receipt first. Nobody picks receipts by hand.
- A unit's ceiling is the value it entered stock at, or the unit price of the revision in force when that is higher. One supplier line can be entered as several invoice lines on the same order line, each with its own price.
- An invoice may bill more than a line's net received quantity, up to the ordered quantity. The excess shows on the order and in Money as “invoiced, not received”. Units invoiced before they are received have the in-force price as their ceiling and carry no price difference.
- “Invoiced, not received” is cleared by a later receipt on that line, which fills those units first at their invoiced price, or by a credit note for those units. Until then the order is not complete.
- An order's “received, not invoiced” balance is the value received and not yet invoiced, less the value invoiced and not yet received. It is zero when every line is settled and price differences are posted.
- A second invoice with the same supplier and invoice number is not posted. The person is shown the first one to reconcile.
- STOCK_RECEIVED_NOT_INVOICED, STOCK_PRICE_VARIANCE, STOCK_TRANSFER and SUPPLIER_ADVANCE_LOSS are reserved: manual expenses cannot use them. A manual expense cannot use the payment method “on account”.
- Any Money total of money paid out counts supplier payments and leaves out entries on account.

Example: on PO-0043, 3 of 4 tires are accepted (450 000 FCFA) and INV-81 bills 4 (600 000 FCFA). Invoiced, not received is 150 000 FCFA. Credit note CN-9 for 150 000 FCFA clears it. The fourth tire is then delivered and invoiced again, or cancelled.

**Recommended when no invoice comes.** The 20 filters worth 100 000 FCFA arrived, and the supplier never sends an invoice. After 30 days, Finance sees the 100 000 FCFA in the list “received, not invoiced”.

- An order is not complete while any received quantity has no invoice.
- Finance, an Administrator or a Director can mark received quantities “no invoice will come”. This records the expense once, at the value the goods entered stock at, with no invoice number. Its evidence state is “not supplied” until a file such as the delivery note is attached.
- A “no invoice” record counts as the invoice for those quantities. A later invoice for the same quantities is refused until the “no invoice” record is reversed.
- A “no invoice” record covers only units already received.
- Received quantities with no invoice after 30 days are listed for Finance as “received, not invoiced” with their amount.

**Recommended supplier credits.** INV-77 bills 8 tires at 155 000 FCFA. The supplier concedes 40 000 FCFA with no goods back, and the store still holds 2 of the tires. Store value falls by 10 000 FCFA and the price variance by 30 000 FCFA. The charged total becomes 1 200 000 FCFA.

- A supplier credit is recorded against one invoice by Finance, an Administrator or a Director. Its evidence state is “not supplied” until the supplier's credit note is attached.
- A quantity credit covers units that were invoiced and are not in stock: returned to the supplier, or billed and never delivered. It is worth those units at the price they were invoiced at, and the amount is computed, not typed. It lowers the line's net invoiced quantity.
- A price credit lowers the amount charged on an invoice line without changing any quantity. It never takes the line's charged amount below zero. It is [split like a price difference](#price-differences) with the opposite sign.
- A cancellation that leaves a line invoiced above its ordered quantity is accepted. The order shows “credit note due from supplier” with the amount and is not complete until the credit is recorded.
- A wrong invoice, “no invoice” record or credit is reversed, never edited.

**Recommended period lock.** On 2 February, with February locked, INV-77 is refused whatever its date. The delivery stays “received, not invoiced” until the month is open.

- Recording a supplier invoice writes the invoice expense and its price-difference entry in one transaction and one posting period. Both post, or nothing is written.
- An invoice dated in a locked month posts in the open current month as a late posting. When the current month is locked, the invoice is refused. Finance records it once the month is open.
- The same rule applies to a “no invoice” record, a credit note and an advance write-off.
- A locked month does not stop a payment, because a payment carries no posting.

### Price differences

**Decided.** Ten brake pad sets entered stock at 25 000 FCFA, and the invoice charges 27 000 FCFA under an approved revision. The difference is 20 000 FCFA. How it splits depends on what the store holds when the invoice is recorded.

| Sets of that part in the store | Store value | Écarts de prix d'achat |
|---:|---:|---:|
| 4 | +8 000 FCFA | +12 000 FCFA |
| 14, because the store also held older sets | +20 000 FCFA | 0 FCFA |
| −2 | Unchanged | +20 000 FCFA |

- When an accepted invoice price differs from the price the goods entered stock at, the covered quantity is the smaller of the invoiced quantity and the quantity of that part the store holds when the invoice is recorded. A store at zero or below covers nothing.
- The price difference of an invoice line is the sum, over the received units it uses up, of the invoice unit price less each unit's entry value.
- The difference on the covered quantity changes the store's value without changing its quantity. The rest goes to the branch cost “Écarts de prix d'achat” (STOCK_PRICE_VARIANCE).
- The split looks only at the quantity on hand, not at which delivery the units came from. So vehicles served later can carry part of a difference: weighted average cannot say which delivery a unit came from.
- An invoice never changes posted issues, returns or vehicle costs. Parts issued afterwards leave at the new average.
- A lower invoice price follows the same split with the opposite sign. It never takes a store's value below zero; any remainder goes to STOCK_PRICE_VARIANCE.
- The difference posts as one allocation entry written with the invoice: −difference in STOCK_RECEIVED_NOT_INVOICED, the store's share in STOCK_PURCHASE, the rest in STOCK_PRICE_VARIANCE. A share of zero writes no line. It posts with the invoice or not at all.

Example: 4 tires entered at 150 000 FCFA under revision 1 and 4 at 155 000 FCFA under revision 2. INV-77 bills 8 at 155 000 FCFA. The difference is 20 000 FCFA, all on the first 4 tires.

### Payments on the order

**Decided.** Garage Akwa asks for a deposit of 465 000 FCFA before delivery. Finance records it as a payment on the order, not as an expense. The later invoice is 850 000 FCFA, so 385 000 FCFA of it is unpaid.

- A payment on a purchase order is a Money record made against the order, with an amount, date, method, reference and optional proof. It is never an expense. It can be recorded before any delivery or invoice.
- The order's payments settle its invoices oldest first. Nobody applies a deposit by hand. Money shows each invoice as unpaid, partly paid or paid.
- The order shows four amounts: paid, unpaid on recorded invoices, paid ahead of invoices, and to be refunded.
- The authorized total counts each received unit at its ceiling and each unit still to be received at the unit price of the revision in force. A payment that takes payments, net of refunds, above it is refused. A cancelled order accepts no payment.
- The charged total is the order's invoices and “no invoice” records, less supplier credits, plus advances written off.
- A refund is a payment with a negative amount. It can be recorded on any order, including a cancelled one. It never takes the order's payments below the charged total; the person is told to record the supplier's credit first.
- The amount to be refunded is payments less the charged total less the value still to be invoiced, when that is above zero. The value still to be invoiced is counted per line, never below zero: received units at the value they entered stock at, units still to be received at the in-force price.
- An order with an amount to be refunded shows “Paid ahead, to be refunded” with the amount, is not complete, and stays in Finance's list until the amount is zero.
- On a cancelled order only refunds and a write-off can be recorded.
- An Administrator or Director can write off an amount to be refunded that will not come back. A reason is required, and the write-off never exceeds the amount to be refunded. It is one posted expense in the reserved category “Acomptes fournisseurs perdus” (SUPPLIER_ADVANCE_LOSS), with the supplier as its party, on account, dated the day it is recorded.
- A wrong payment or write-off is reversed, never edited. If the supplier pays after a write-off, the write-off is reversed and the refund recorded.
- Supplier payments belong to Money and stay visible there when PURCHASING is off. With PURCHASING off, no order payment can be recorded until Money gets its own supplier payment action (#99).

Example: 4 tires entered at 150 000 FCFA, then a revision lowered the tire price to 145 000 FCFA for the 4 still to come. An invoice for the first 4 at 150 000 FCFA is accepted, because their ceiling is the value they entered at. The authorized total is 4 × 150 000 + 4 × 145 000 = 1 180 000 FCFA.

Example: 20 filters were invoiced and paid, 100 000 FCFA. 4 go back to the supplier. A refund of 20 000 FCFA is refused, because the charged total is still 100 000 FCFA. Finance records a quantity credit of 20 000 FCFA, then the refund. The charged total is 80 000 FCFA, payments are 80 000 FCFA, and nothing is unpaid.

| Event on a cancelled order | Paid | Charged | To be refunded |
|---|---:|---:|---:|
| Cancelled after 465 000 FCFA paid and 100 000 FCFA invoiced | 465 000 FCFA | 100 000 FCFA | 365 000 FCFA |
| The supplier refunds 300 000 FCFA | 165 000 FCFA | 100 000 FCFA | 65 000 FCFA |
| An Administrator writes off the last 65 000 FCFA. The order is complete. Money shows 100 000 FCFA of purchases and 65 000 FCFA of lost advance. | 165 000 FCFA | 165 000 FCFA | 0 FCFA |

### When an order is complete

**Recommended.** Every tire on an order is delivered and the invoice of 1 200 000 FCFA is verified. 800 000 FCFA is paid and 400 000 FCFA is due in 30 days. The order shows “Complete · Unpaid 400 000 FCFA”. It stays in the list of invoices to pay until payments reach the charged total. Nobody presses close.

- A purchase order is complete when every line is settled and no amount is to be refunded.
- A line is settled when its net received quantity (received less returned to the supplier) equals its ordered quantity after cancellations, and its net invoiced quantity (invoiced less credited) equals its net received quantity.
- Completion is computed from the order's lines, receipts, returns, invoices, credit notes, payments and write-offs. There is no close action and no stored closed status.
- Payments can be recorded on a complete order.
- A complete order becomes open again when a supplier return leaves a received quantity short.
- An order stays open while goods are expected, received goods have no invoice, goods are invoiced and not received, a credit note is due, or an amount is to be refunded.

## Transfer orders

**Agreed scope.** A transfer order moves existing stock between stores. It has a source and destination, quantities and a history. It carries no supplier charge.

**Agreed initiation rule.** Either branch or an authorized head office user can start the same transfer order. A technician in Yaoundé can request ten tires from Douala, a technician in Douala can offer to send them, or head office can initiate the move. Starting the order grants no approval or dispatch rights and moves no stock.

**Agreed approval rule.** Each company sets its transfer policy under **Company settings → Approvals → Transfers**, independently of purchase thresholds. The policy can distinguish transfers within a branch from transfers between branches. ROUTIQ calculates the transfer value from the requested quantities and the source store's weighted-average costs. Approval alone moves no stock. The destination must confirm what physically arrives, even for automatically approved transfers.

Transfers start with [mandatory review](#configure-thresholds). For example, a company could later enable automatic approval within a branch, have the sending branch's Administrator review interbranch transfers up to a chosen limit and require a Director above that limit. These are illustrative settings. The company chooses the limits and reviewers.

**Agreed handoff rule.** Any Technician, Administrator or Director with access to the sending branch can dispatch an approved transfer. Any of those roles with access to the destination branch can confirm receipt. The receiver must be a different person from the dispatcher, even for a transfer within one branch or when someone has access to both branches. Record who confirmed each action, when they confirmed it and the actual quantities per item at each end.

**Recommended workflow.** Douala dispatches 10 tires to Yaoundé, and Yaoundé confirms 9. One tire, carried at 150 000 FCFA, stays in transit on Douala's books. If it turns up, Yaoundé confirms it. If not, a Douala Administrator or Director who neither dispatched nor confirmed settles it as lost, and 150 000 FCFA goes to stock adjustments on Douala. Use the purchase order's multi-item picker with quantities.

**Decided 22 December 2026: stock limits on transfers.** Yaoundé asks Douala for 7 filters and Douala has 6. The form says 6 are available and does not send the request.

- One end of a transfer must be a branch where the person works. When the source is another branch, the destination list offers only the person's own branches.
- For each chosen item the form shows how many units the source store can give, even to someone without access to that branch. It shows that quantity only, never a price or the store's other items.
- Available means the units in the store, less the units held for other transfers that are requested or approved and not yet dispatched. A transfer holds its units from the request. Rejecting, cancelling or dispatching it ends the hold.
- A request for more than is available is refused, on the form and on the server.
- Approval checks again and is refused while units are missing. The transfer stays waiting, so it can be approved later or rejected.
- The workshop can still use held parts. An approved transfer can therefore be short at dispatch, which is why the dispatch checks what the store holds.
- If the records are wrong, the transfer waits until the stock is received or counted.

1. **Request and approve.** Name two different stores, the parts and quantities. In this release each branch has one store, so a transfer runs between two branches. The request takes a company number and waits for review. An Administrator or Director with access to the source branch, other than the requester, approves it. Approval rules match on the source branch. Before dispatch, the requester or an Administrator or Director with source access can cancel. A transfer is never edited after submission.
2. **Dispatch once.** A transfer has one dispatch. A quantity above what was approved, or above what the source store holds, is refused, so a dispatch never takes a store below zero. The storekeeper can choose to send less. Quantity approved but not dispatched lapses; sending it later needs a new transfer, and the transfer says how much was sent, such as “Complete, 6 of 10 sent”. If the shelf holds more than the books show, count the store first. Parts leave at the source store's weighted average, and that carried value travels with them. Dispatch writes no Money entry.
3. **Confirm.** The destination confirms in one or several steps. Each confirmation moves at most what is still in transit. Anything above is noted and corrected by a count at the destination. A late arrival is a further confirmation, accepted any time before the units are settled. Each confirmation adds its quantity and its share of the carried value to the destination store. The dispatcher cannot confirm.
4. **Settle.** An Administrator or Director with access to the sending branch, who neither dispatched nor confirmed that transfer, settles units still in transit. A reason is required. Back at source returns the units to the sending store at their carried value. Lost or damaged writes the carried value off to STOCK_ADJUSTMENT on the sending branch. A transfer is complete when no unit is in transit.

**Recommended Money for transfers.** Yaoundé confirms the six filters from the worked example, worth 30 000 FCFA. Douala records −30 000 FCFA in STOCK_PURCHASE and +30 000 FCFA in STOCK_TRANSFER. Yaoundé records +30 000 FCFA in STOCK_PURCHASE and −30 000 FCFA in STOCK_TRANSFER. When Yaoundé issues 2 of them, its STOCK_PURCHASE falls by 10 000 FCFA.

- Each confirmation writes two entries in one transaction, one per branch. Every Money entry and all its postings belong to one branch.
- STOCK_TRANSFER (“Transferts de stock entre agences”) sums to zero across the company. It is reserved. A branch's cost report shows it as its own line: positive for stock sent, negative for stock received.
- For each transfer line, the value dispatched equals the value confirmed, plus the value settled, plus the value still in transit.
- When a transfer is complete, each branch's STOCK_PURCHASE has changed by exactly the value its store lost or gained through that transfer.
- STOCK_PURCHASE is not the value on the shelf. Opening stock, and a direct receipt whose expense waits for approval, add store value with no posting. No report and no test states that the two are equal.
- A confirmation into a locked current month is refused, as other stock facts are.

**Recommended branch access.** A transfer is one record, readable when its source or destination branch is in the reader's scope. Yaoundé can request tires and see what was dispatched without seeing Douala's stock list or its value. The one exception is the quantity available of an item being requested, described above. The record shows parts, quantities, people and times for both ends. On the record, store balances and values appear only for branches in the reader's scope, and values only to roles that see stock value. Creating a transfer needs access to either branch. Approving, rejecting, dispatching and settling need access to the source branch. Confirming needs access to the destination branch.

**Recommended transfer note.** Douala downloads the note when it sees the approval. At 7:00, with no signal, the storekeeper writes 10 by hand in the dispatched box and the driver leaves with the paper. After 13:00 the storekeeper records the dispatch, and the note can be reprinted with the recorded figures. If the store's records show fewer than 10, the dispatch is refused until a missing receipt or a count corrects them.

- The transfer note can be generated from the moment the transfer is approved.
- Before the dispatch is recorded on the server, the note prints the approved parts and quantities, both stores, the requester and the approver. It has empty boxes for the quantity dispatched, the dispatcher's name and signature, and the date. It is marked “Before dispatch”.
- Once the dispatch is recorded, the note prints the dispatched quantities, the dispatcher and the date.
- The app offers the note for download as soon as the transfer shows as approved. The downloaded file prints and shares with no signal.
- ROUTIQ records who generated each copy, when, and whether it was before or after dispatch. The note shows no values.

The within-branch transfer policy is not shown until a branch can hold a second store.

A company-wide total counts stock in stores plus stock in transit exactly once. Stock in transit is unavailable for issue at either store. A branch sees only its authorized side of the transfer and the information needed for the handoff.

## Stock control

These **current** rules continue to apply to stock received through orders.

| Action | Rule |
|---|---|
| Opening stock | Enter existing quantities at a price. No new purchase expense. |
| Valuation | Keep quantity and total value per item and store. Ten filters at 5 000 FCFA plus twenty at 6 500 FCFA give 30 filters worth 180 000 FCFA, or 6 000 FCFA each. |
| Issue | Issue to an active vehicle or an approved work order in progress. Allocate the cost once to the vehicle. An overdraw produces a visible negative balance warning. |
| Return | Link unused parts to the original issue. Return at most what is still out and reverse that share of the allocation. |
| Count | Record the physical quantity. A matching count normally needs no adjustment. A discrepancy or residual value at zero quantity requires another person's decision. |
| Adjustment | Only approval changes the balance. If the stock moved after counting, reject the stale count and recount, even if the quantity came back to the same number. |
| Correction | Keep the original and its reversal or replacement in history. Never silently overwrite posted movements. |

**Recommended additions.** Orders and transfers add movements, and the rules above still apply to them. A supplier return takes parts out at the price the supplier charged. A price difference changes a store's value without changing its quantity. A dispatch takes parts out of the source store at its weighted average, and a confirmation adds them to the destination with their carried value. Units in transit cannot be issued, counted or transferred from either store. Company stock value is the value in stores plus the carried value of units in transit.

Trace an item from a store balance to the movements behind it. Follow a receipt to its supplier and, when available, its order and invoice. Follow an issue to the vehicle and optional work order. Weighted averages support cost allocation. They cannot establish which individual tire came from which delivery without additional identification.

## People and branch access

The [current access matrix](../reference/roles-and-access.md) governs existing actions. The final column describes the proposed division of work for orders. Technician sharing, purchase receiving, configurable payment recording and the [transfer initiation, approval and handoff rules](#transfer-orders) are agreed.

| Role | Current Stock responsibilities | Order responsibilities |
|---|---|---|
| Director | See values, manage the catalogue, receive, issue, reverse and oversee eligible counts | Set limits and approve orders, including their own purchases under the default policy |
| Administrator | Manage stock, view value, receive, issue, count and approve eligible discrepancies | Set company rules and approve other people's orders within assigned limits |
| Finance | Read stock quantities and values, handle Money | Verify invoices and reconcile supplier payments |
| Technician | Create parts, receive, issue, return and count. See quantities without general stock valuation | Prepare purchase orders, share approved versions, receive deliveries and request transfers from either end |
| Cashier | No general Stock access | Cash payment recording, if authorized in Money |
| Driver | No general Stock access | No purchasing authority from transporting a delivery |

Branch scope limits access. Choosing a branch in the interface only narrows what is displayed. A transfer does not grant access to the other branch's entire catalogue balances; its form shows only the quantity available of each chosen item. A quoted unit price on an order does not grant the technician access to cost reports.

**Agreed receiving rule.** Any Technician, Administrator or Director with access to the destination branch can receive an approved purchase order. The requester need not be present or reassign the order. Record the actual receiver on each delivery, including partial deliveries. Receiving goods grants no additional payment authority.

**Agreed payment rule.** Each company decides whether Technicians can record supplier payments against approved purchase orders within their branch access. When disabled, a Technician can still receive goods and supply proof of payment for an authorized person to record in Money. When enabled, the Technician can record the payment directly against the order. Each payment must fit within the remaining authorized balance after earlier payments, including deposits. Recording a payment grants no authority to approve or increase the purchase.

**Recommended permissions.** Marie works in Finance with access to Yaoundé only. She cannot record INV-77 for a Douala order; a Finance user, Administrator or Director with Douala access does. Purchase order actions need access to the order's destination branch. Transfer actions need the branch shown.

| Action | Who |
|---|---|
| Submit an order or a revision | Technician, Administrator or Director |
| Lower a quantity, remove a line or cancel | Before the first receipt: the requester, an Administrator or a Director. After it: an Administrator or a Director |
| Approve or reject a revision | An Administrator or Director other than its submitter |
| Self-approve a purchase order | A Director, on a revision they submitted |
| Share or mark sent | Technician, Administrator or Director |
| Return goods to the supplier | Administrator or Director |
| Record an invoice, a credit note or a “no invoice” record | Finance, Administrator or Director |
| Record a payment or a refund | Director, Administrator or Finance; a Cashier in cash only; a Technician only while “Technicians record supplier payments” is on |
| Reverse a payment | Director, Administrator or Finance |
| Write off an advance | Administrator or Director |
| Change “Technicians record supplier payments” | Director or Administrator, company-wide |
| Approve, reject or dispatch a transfer | Source branch, under the agreed rules |
| Confirm a transfer | Destination branch, never the dispatcher |
| Settle units in transit | An Administrator or Director with source access who neither dispatched nor confirmed |

- A Technician cannot record an invoice or a credit note. When receiving, the receiver can attach the delivery note and the supplier's invoice as files. A receipt with an invoice file and no recorded invoice is listed for Finance.
- The setting “Technicians record supplier payments” is off for a new company. It applies company-wide, needs the server, and each change records who made it and when.
- A Driver cannot record supplier payments.
- Finance and Cashiers can open the purchase orders of their branches once invoices and payments ship; until then only a Director, an Administrator or a Technician can. They see the order, its lines and its payments, and no stock balance or stock value from it.
- Recording an invoice or a payment grants no right to approve or increase an order.

Preserve the identities of the requester, approver, person sharing, dispatcher, receiver and person recording payment separately.

## What ships first

**Decided.** Go-live Stock stays direct receipts. Purchase orders ship next as the PURCHASING module, off until the vendor grants it. The vendor grants it only once ordering, receiving, invoices and payments all work, so no company holds an invoice it cannot mark paid. Transfer orders ship second. Editable approval limits ship after transfers.

The first purchasing release contains: create, approve, revise and cancel; the supplier copy PDF; receiving against lines with refusals and supplier returns; supplier invoices with price variance and credit notes; payments on the order, including deposits.

Build order, one mergeable step at a time, each with its screen:

1. The order: submit, review, self-approve, cancel. It writes no stock movement and no Money entry.
2. Revisions and the supplier copy.
3. Receiving against the order and supplier returns.
4. Supplier invoices, credit notes and price differences.
5. Payments on the order.
6. Transfer orders: request and review, then dispatch, confirm and settle, then the transfer note.
7. Editable approval limits.

[ADR-0017](../adr/0017-orders-wait-for-a-second-person.md) amends [ADR-0014](../adr/0014-the-team-request-list-is-scope.md) and moves purchase orders out of “Later”. Picking the supplier from the supplier list on direct receipts is already ADR-0014 item 1 and goes first.

Out of both releases: a second store per branch, email sending, held stock other than units held for a transfer, the illustration library, fitment search, warranty links, serial tracking, partial supplier returns of direct receipts, and payments for expenses with no order (#99).

## Owner decisions

Three recommendations change Money or the owner's build order, so they waited for the owner, who said yes to all three on 22 December 2026. Everything else above marked Recommended stands unless the owner overturns it.

| Decision | Answer | What it opens |
|---|---|---|
| Build purchasing now, ahead of the order in ADR-0014 | Yes. Purchase orders, then transfer orders, are built now, ahead of km readings, Notifications, service reminders and the rest of ADR-0014's order, as a PURCHASING module no company gets until ordering, receiving, invoices and payments all work. Go-live Stock stays direct receipts. [ADR-0017](../adr/0017-orders-wait-for-a-second-person.md) records it. See [What ships first](#what-ships-first). | Every order and transfer step, 1 to 7. Picking the supplier from the list on direct receipts (ADR-0014 item 1) does not wait. |
| An unpaid supplier invoice counts as spend | Yes. Money shows an unpaid supplier invoice as spend on its invoice date, with payment method “on account”. An invoice can be recorded for goods billed and not yet received, up to the ordered quantity. Payments on orders are built now instead of waiting for #99. Until now every ordinary entry meant money that moved. See [Invoices in Money](#invoices-in-money) and [Payments on the order](#payments-on-the-order). | Steps 4 and 5. Step 3 relies on it too, because an order-linked receipt writes no expense. |
| Where an invoice price difference goes | Yes. An invoice price difference is added to the store's value for as many invoiced units as the store still holds of that part, from any delivery. Only the rest becomes the branch cost “Écarts de prix d'achat”. Vehicles already served are never re-costed; vehicles served later can carry part of the difference. A price credit follows the same rule with the opposite sign. See [Price differences](#price-differences). | Step 4. |

This document covers Stock and its connections to other modules. Payments for supplier bills with no order (#99), a general settings redesign, automated notifications, serial tracking and warranty claims belong in separate work. The [Stock design reference](../design/consistency/stock.html) contains the earlier screen studies. The [architecture](../../ARCHITECTURE.md) governs implementation.
