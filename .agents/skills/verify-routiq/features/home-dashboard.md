# Home dashboard

Home (`/`) is the Dashboard ("Tableau de bord" / "Dashboard"). It is made of cards; the role decides the default ones, each person arranges their own copy, and it has no tabs.

- **Director:** the result, To do, the fleet, where the money went, trucks, month by month and, with several branches, the branches. An **Administrator** starts without the fleet and the branches, and reads their own branches; a branch or company with no revenue reads expenses, and no profit.
- **Finance:** To do first, then the result, the latest expenses and where the money went.
- **Cashier and driver:** their own work: missing receipts to add, their entries with their state, and the driver's trips. No company result.
- **Technician:** Home opens Maintenance.

The period is one line of choices: This month (no `?range`), Last month (`?range=last-month`), Last 12 months (`?range=12-months`). On a fresh seed this month has nothing counted and offers last month's result as a link; the 12 months hold the July trips.

## Sub-features

- `money-result`: Profit or Loss, "Revenue … − Expenses …", a comparison when the books reach back that far, and "See how we got this".
- `money-left-out`: what the result leaves out. "Not counted in this result yet: … to approve." opens exactly those entries.
- The trace (`trace-link`, `trace-row`, `trace-sum`, `trace-not-counted`): one dialog, one level at a time, down to the entry. Its read is `GET /v1/finance/trace`.
- `money-todo`: five rows on a computer, three on a phone, one per truck. "See all" opens `/to-do`, which lists them all.
- `money-categories`, `money-vehicles`, `money-months`, `money-latest`, `money-fleet`, `money-why`, `money-branches`. Each stands in a `[data-card='<name>']`.
- Arranging: Customize ("Personnaliser") opens `card-picker`. Each card has a handle, `#dashboard-grip-<name>`, that drags, takes the keyboard and opens a menu on a tap. Saved with `arrange-my-dashboard`, read at `GET /v1/dashboards/layout` (`cards: null` is the default).
- A month in `money-months` is a button. It opens its details in the trace dialog, with `trace-month-expenses`.
- `/profit-by-vehicle` and `/profit-by-branch`: the page Profit, with the second tab only when there is more than one branch.
- `/dashboards` ("Mes tableaux de bord" / "My dashboards"): dashboards people keep for themselves. One opens on Home at `/?dashboard=<id>`; the link to the list is at the foot of Home for whoever has one.

## How to get to it (user POV)

- Sign in; Home is the landing page.
- Sidebar "Tableau de bord" / "Dashboard".

## Driving it with pnpm verify

- **The company's Home.** `pnpm verify drive flow:dashboard --role director --lang en` (add `--viewport 390x844`, or `--role finance`, `--role admin-yde`). It logs each sum it checked against `GET /v1/finance/overview` and every level of the trace.
- **A person's own work.** `pnpm verify drive flow:dashboard --role cashier` (or `driver`). It compares the two lists with `GET /v1/finance/entries?recordedBy=ME`.
- **Arranging it.** `pnpm verify drive flow:dashboard-arrange --role director --lang fr` (and `--viewport 360x740`, which moves a card by touch). It leaves the default Dashboard.
- **My dashboards.** `pnpm verify drive flow:dashboard-builder --role director --lang en`. It removes the dashboard it makes.
- **The summary schedule.** `pnpm verify drive flow:summary-schedule --role director --lang en` proves the setting in Company settings and `notice.schedule` on each Overview read. No page shows the notice any more.

## Gotchas

- The figures' slots repeat on `/finance`: name the page before the slot.
- A loss is written "Perte 120 000 FCFA" / "Loss 120 000 FCFA", with no minus sign. `signedFrancs` in `tools/verify/money.ts` reads it.
- To do on Home reads `GET /v1/todo?oneRowPerVehicle=true`; without the parameter the read has one row per problem.
- A full-page screenshot resizes the window, and that lets go of a card being dragged: pass `windowOnly: true` to `shot`.
- The "saved" message is a `dialog` too: find the picker by `[data-slot='card-picker']` and the trace by `[data-slot='trace-sum']`.
