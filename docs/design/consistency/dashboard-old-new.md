# The old Dashboard beside today's

What the Dashboard showed before it was made simpler (#877, compared at `3c4fe681`), and where each thing is now (#883). The owner felt the simpler one had lost things people used. "Default" means the card is there without asking; "Customize" means a person adds it with the button of that name.

| What it was | Who needed it | Back? | Why, and where it is now |
|---|---|---|---|
| **Why the profit changed**: a stepped chart from last period's result to this one | Director, Finance | Yes, Customize | It answers "what happened?". It is a list now, one change a line, because the steps could not be read on a phone. Each line opens its entries and the lines add up |
| **Trucks that can drive**, a tile | Director, Administrator | Yes, default for the Director and the Administrator | On the Fleet card. The Trucks card keeps to money |
| **Cost per km**, a tile | Director, Administrator, Finance | Yes, default for the Director and the Administrator | On the Fleet card, "Not known yet" when no km are recorded |
| **Km driven**, which the cost per km rested on without showing it | Director, Administrator | Yes, default for the Director and the Administrator | On the Fleet card, with how many trucks have known km |
| **Revenue, expenses and profit**, three tiles with their change | Everyone who reads the result | Never left, in another form | One card: the result large, "Revenue − Expenses" under it, one comparison. The change of each is on Why the result changed |
| **Result by branch**, a chart with a tab of its own | Director of a company with several branches | Yes, default for the Director | On the Branches card. It is offered only when more than one branch has trucks, since one result has nothing to compare with. The page Profit lists every open branch, also one without trucks |
| **Coming up**: papers and maintenance due soon | Administrator, Director | Yes, Customize | To do already names what is due now; this one is for planning ahead |
| **Month by month** as lines, with a table beside it | Director | Never left, in another form | Bars. It shows on a phone again, and each month opens its details |
| **Truck profit**: every truck with trips, km, revenue, expenses and profit | Director, Finance | Partly | The card names the losses and the best. The page Profit keeps the full table |
| **The three ready-made dashboards**: Company, Money, Fleet | Nobody by name; each stood in for "let me choose" | No | Each role has a default and arranges its own cards. Three to choose from came before the first figure |
| **Edit** and **New** at the top of the Dashboard | Whoever arranged a dashboard | No | Cards are dragged where they stand. Dashboards people already saved still open from My dashboards |
| **A sentence that summed up the month**, with a status badge | Director | No | It said the result again in words |
| **What was counted and what was not**, a paragraph | Finance | Never left, in another form | Under the result: each thing not counted is a link to exactly those entries |
| **Profit as a share of revenue** | Finance | No | The two amounts it comes from are on the card, and one more figure slowed the reading |
| **Tabs** To do, Trucks and Branches | Everyone | No | "See all" on each card opens the same page |
| **3 months**, a period | Finance | No | Last month is there instead, the one people close and discuss |

## What each role starts with

A computer reads two columns, a phone one column in this order.

| Role | Cards |
|---|---|
| Director | Result, To do, Fleet, Where the money went, Trucks, Month by month, Branches |
| Administrator | Result, To do, Fleet, Where the money went, Trucks, Month by month |
| Finance | To do, Result, Latest expenses, Where the money went |
| Cashier, Driver | Their own work. Nothing to arrange |
| Technician | Maintenance. Nothing to arrange |

A card a role or a company's modules rule out is not offered in Customize, not drawn, and its figures are not asked for.

## How a card moves

- **Mouse:** drag it by its heading or its handle.
- **Touch:** hold the handle for a moment, then move. A swipe scrolls, even one that starts on the handle.
- **Keyboard:** Space on the handle, the arrows, Space. Escape cancels.
- **Neither:** a tap on the handle opens Move up, Move down, Other column and Remove.

Each change is saved on the person's account at once, and the message that says so has Undo. What could not be saved stays on the screen under a banner with Try again, and is sent when the connection comes back while the app is open. A change made on another device asks which arrangement to keep.

## Months

A month in a chart is a button. It opens that month's revenue, its expenses by category and its result, and each line opens its entries. `components/overview/month-columns.tsx` on the Maintenance Overview and the months on a truck's Money tab do not do this yet.
