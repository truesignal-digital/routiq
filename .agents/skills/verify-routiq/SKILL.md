---
name: verify-routiq
description: "Run the real ROUTIQ app (Postgres, S3 storage, Fastify API, Vite web) on an isolated slot and drive it like a user with a headless browser, capturing screenshots, console errors, failed requests, API responses and read-only DB rows as evidence. Use to prove a UI, command or read change works in the running app, to reproduce a bug, or before claiming a feature is done. CLI: pnpm verify."
---

# Verify ROUTIQ

`pnpm verify` (`tools/verify/`) starts a private copy of the stack on a numbered slot, seeds the Transports Ngwa and Littoral Voyages demo workspaces, and drives the web app with Playwright. Evidence lands in `.verify/` at the checkout root and survives teardown. The feature map in [`features/README.md`](features/README.md) says how to reach and prove each feature.

Never touch the owner's dev stack: Postgres on 5435 with volume `routiq_pgdata`, the API on 3001, web on 5173, the demo box on 8080. The CLI refuses those ports and only ever removes `routiq-verify-N` compose projects.

## Launch

```bash
pnpm install --frozen-lockfile      # once per checkout
pnpm verify up                       # slot 1; pick another with --slot N (0-99) or ROUTIQ_VERIFY_SLOT
```

`up` needs Docker running. It:

1. writes `.verify/slots/N/compose.yml` and starts compose project `routiq-verify-N`: Postgres 17 and RustFS storage (the digest `docker-compose.yml` pins), each with its own volume, published on loopback only;
2. starts the API from this checkout (`apps/api/src/boot.ts`, which migrates, creates the `artifacts` bucket and serves) with S3 wired in, so uploads work;
3. runs `apps/api/scripts/seed-demo.ts`;
4. starts Vite with a generated config that spreads `apps/web/vite.config.ts` and points the dev server and the `/v1` proxy at the slot.

Slot N owns ports 24000+10N: Postgres +0, storage +1, API +2, web +3, the Console's server +4, the Console +5. Slot 1 is web `http://127.0.0.1:24013`, API `http://127.0.0.1:24012`. Ready means `up` printed `web up, proxying /v1 to the slot API`; it takes about 15 s warm. PIDs, ports and log paths are in `.verify/slots/N/state.json`.

- `pnpm verify up --built` builds the web app and serves the build with `vite preview` (same port, same `/v1` proxy), so load times match a deployed app. `pnpm perf` needs it; the dev server's unbundled cold load says nothing about users. Rebuild by `down` then `up --built` after web changes.
- `pnpm verify up --console` also starts our own Console (`apps/console`) and its server, on `http://localhost:24000+10N+5`: `localhost`, not `127.0.0.1`, because its server accepts one address only. On a slot that is already up it adds just the Console. `flow:console-sign-in` creates the staff account it needs.
- Already up: `up` says so and does nothing else. `pnpm verify up --reseed` resets both demo workspaces (`seed-demo --reset`) on a running slot; do this between runs that mutate data.
- A port in use means another checkout holds that slot. Pick another `--slot`; never kill its processes.
- Two checkouts can run at once on different slots. Code changes in this checkout reload in the web app (Vite HMR); API changes need `down` then `up`.

Teardown is `pnpm verify down` (see Cleanup).

## Doctor

```bash
pnpm verify doctor [--slot N]
```

Read-only. One PASS/FAIL line per check, exit 1 on any failure: containers healthy, database reachable, migrations applied (rows in `drizzle.__drizzle_migrations` = entries in `apps/api/drizzle/meta/_journal.json`), API `/health` with the port held by this slot's own process group, storage live, web serves the app, web proxies `/v1` to this slot (`GET /v1/me` → 401), and every seeded account logs in. Run it before the first drive and again after anything surprising. `pnpm verify status` lists slots that are up; `pnpm verify logs [api|web|seed|consoleApi|console]` tails their logs.

## Drive

```bash
pnpm verify login --role admin --lang en                 # log in through the UI, screenshot home
pnpm verify drive /assets /finance/entries --role director # visit routes in-app, one screenshot each (alias: ui)
pnpm verify drive flow:vehicle-workspace --role admin --lang en --video
pnpm verify drive path/to/script.ts --role finance         # your own DriveScript
pnpm verify api GET /v1/me --role finance                  # API as a seeded account, JSON out
pnpm verify api POST /v1/commands/approve-entry --role finance --json @body.json
pnpm verify db "select entry_number, status from financial_entries order by 1"
```

Options for `login` and `drive`: `--role` (default `director`), `--lang fr|en` (default `fr`), `--reel` (records the screen and builds `reel.mp4`, see Reel), `--throttle phone` (CPU 4x slower and slow 4G: 150 ms RTT, 1.6 Mbps down, like the pilot users' phones; applied after sign-in, because the dev server's unbundled cold load says nothing about a built app's), `--video` (records `drive.webm`), `--viewport 360x740` (phone; the sidebar becomes a sheet), `--strict` (fail on console errors), `--headed`.

Every drive logs in through the real form (Workspace `transports-ngwa`, Username, PIN code, "Se connecter"). Seeded accounts, from `apps/api/scripts/seed-demo.ts`:

| `--role` | User | PIN | Role | Branches |
|---|---|---|---|---|
| `director` | emilienne | 111111 | DIRECTOR (Direction) | all |
| `admin` (`manager`) | boris | 222222 | ADMIN (Administrateur) | all |
| `admin-yde` | amadou | 555555 | ADMIN | YDE only |
| `finance` | nadege | 777777 | FINANCE | all |
| `cashier` | clarisse | 888888 | CASHIER (Caissier / Caissière) | DLA only |
| `technician` | herve | 666666 | TECHNICIAN (Technicien) | all |
| `driver` (`field`) | sali | 333333 | DRIVER (Chauffeur) | all |
| `driver-yde` | patrice | 444444 | DRIVER | YDE only (sees no trucks) |

The seed also creates a passenger company, `littoral-voyages` (Littoral Voyages, PASSENGER_TRANSPORT, branches DLA and YDE), from `apps/api/scripts/seed-demo-passenger.ts`. Its accounts log in to that workspace automatically:

| `--role` | User | PIN | Role | Branches |
|---|---|---|---|---|
| `passenger-director` | josiane | 101010 | DIRECTOR | all |
| `passenger-admin` | paul | 202020 | ADMIN | all |
| `passenger-finance` | aline | 404040 | FINANCE | all |
| `passenger-cashier` | grace | 606060 | CASHIER | DLA only |
| `passenger-technician` | bertrand | 505050 | TECHNICIAN | all |
| `passenger-driver` | eric | 303030 | DRIVER | all |

Role codes and usernames work too (`--role FINANCE`, `--role boris`); a bare role code picks the trucking account. Who may do what: `docs/reference/roles-and-access.md`.

**Language.** The app starts in French. A choice made on More is stored per device in `localStorage["routiq-language"]` and survives full loads (#127). `--lang en` switches through the UI (Plus → English) after login, so every run starts from a clean browser and proves the switch. Navigate by clicking or with `ctx.nav(route)`; `page.goto` is fine for deep links now that the choice persists.

**Flows** are committed DriveScripts in `tools/verify/flows/`, run as `flow:<name>`. Each drives one feature by clicks and ends with a read-only API cross-check:

| Flow | Proves | Mutates |
|---|---|---|
| `dashboard` | Home for Direction, Finance and the Administrator: the result over 12 months = `GET /v1/finance/overview`, its categories add up to the expenses and its trucks and company costs to the profit; "See how we got this" goes down to one entry, each level adding up to the one above; "Not counted in this result yet" opens exactly the entries it sums; To do lists `GET /v1/todo?oneRowPerVehicle=true`; Profit has a page. A branch with no revenue gets the costs view (`--role admin-yde`); the cashier and the driver get their own work, and no company result. Desktop or `--viewport 390x844` | no |
| `console-sign-in` | Our own Console (`up --console` first): the real `operator create` prints a link → password, authenticator key, codes computed from it → Home, which names no company; the cookie is HttpOnly, Secure and SameSite=Strict; a wrong password, a password alone, a used code and a used link are refused; `operator disable` ends the open session (#364). Desktop or `--viewport 390x844`. It closes its account at the end, so it can run again | staff account only |
| `switch-user` | sign out, sign in as the cashier, role from `GET /v1/me` | no |
| `vehicle-workspace` | trucks list → VH003 → every tab the role sees | no |
| `history-stories` | VH001's History (#886, #852): one repair from the report to the road is one closed block; opened, its lines equal `GET /v1/assets/:id/stories`; the items and their store show to the Stock roles and not to the driver or the cashier, money spent, and the part still to approve, only where the server sends it; Filters and one kind. Desktop or `--viewport 360x780`, any role | yes (arranges the repair once) |
| `edit-details` | Details → Edit details → make and model saved | yes |
| `add-note` | VH003 → Add note: empty submit shows the error summary and sends nothing, its link focuses the field, then the note lands in `GET /v1/assets/:id/history` (#290). Desktop or `--viewport 390x844` | yes |
| `log-fuel` | as the driver, VH003 → Log fuel on the Quick entry layout: opens with focus in the amount, empty submit lists what to fix, the optional fold counts what is filled, the station is picked (or created) from the supplier list, a fill-up with a reading lands as a FUEL entry and the new last odometer (#292). Desktop or `--viewport 390x844` | yes |
| `assigned-driver` | VH003 → All actions → Change assigned driver → Details and History say assigned driver, never custodian (#91) | yes |
| `work-order` | create a work order from a problem, complete it with a 55,000 XAF cost | yes |
| `repair-inbox` | the whole repair with four sign-ins (#885): the Director reports a truck that can't drive → the technician says "I'm on it", plans and finishes → the Administrateur puts it back on the road → the driver says "Not repaired" with a photo → it is first in the technician's inbox; each step read back from `GET /v1/maintenance/inbox`. Run with `--role director` after a reseed | yes |
| `refused-repair` | as the Administrateur (#764): refuse two finished repairs with a reason and a photo, one with a problem behind it and one without; both problems carry them, and approving the next finish resolves the problem. Desktop, then phone | yes |
| `issue-severity` | as the driver: report a problem on VH001 unticked, then Mark as safety-critical → grounded, History shows it; `--role admin` after it: take the mark off with a reason → still grounded (#96) | yes |
| `direction-note` | as Direction: write a note on VH001 → it waits in Now → To do; `--role driver` after it: the note is in the To do, Mark as seen → it leaves, the note says "Seen by" (#98) | yes |
| `finance-entry` | entries list → drawer → Open full screen → detail | no |
| `work-order-link` | as Finance: a posted work-order entry's "Linked to" names the order by its description, never an id fragment, in the Money list, the side panel and the full page; the link opens the order in its vehicle's Maintenance tab (#547) | no |
| `suppliers` | as Direction: VH003 → Log fuel → the Station picker creates "Total Bonabéri" (fuel station) without leaving the form; Company › Suppliers lists it; Money › By supplier shows its 45,000 for the month with the total equal to the rows; the row opens Entries filtered to that supplier and month. Cross-checked on `GET /v1/suppliers`, `/v1/finance/entries` and `/v1/finance/supplier-spend` (#754). Desktop or `--viewport 390x844` | yes |
| `approve-entry` | Money → Waiting for your approval → row Approve (one tap) → entry POSTED | yes |
| `money-page` | Money module page: one title over Overview · Entries · To approve, the result = `GET /v1/finance/overview`, the period in the address, To do there for Finance and not for the Director or an Administrator (they have it on Home), Missing receipt filter, To approve → Approve, Back keeps the tab, old approvals links → To approve; cashier: no To approve, no profit (#314, #664) | yes |
| `km-daily-status` | Km and daily status (#668): Trucks Overview on-the-road tile and fleet board = `GET /v1/assets/usage` (rows, table view), To do's row for a truck whose fuel per km is far above the fleet median, Trips Overview km driven empty and revenue per km by route, Maintenance Overview days off the road per month. `--role technician`: the board and days off the road, no money per km. Needs closed trips this month: arrange them with real commands first (the seed has none). Desktop or `--viewport 390x844` | no |
| `can-drive` | One can-drive count: the Dashboard's Trucks card and the Trucks Overview tile both show `GET /v1/assets/overview`'s can drive out of the fleet not disposed, in the caller's branch scope (`--role admin-yde` for one branch) (#699). Desktop or `--viewport 390x844` | no |
| `money-date-format` | Money reads "450 000 FCFA" and dates "29 July 2026" in both languages (#712): the Dashboard, the Money list (short month in the table), an entry panel (whole date), Trucks Overview, a trip page ("29 July 2026, 08:15"), VH003's Money tab, and the record form's date field (dd/mm/yyyy). Fails on "FCFA 450,000", a two-digit year, the month before the day or a 12-hour time. `--lang en` or `fr`; desktop or `--viewport 390x844` | no |
| `module-overviews` | Trucks, Trips and Maintenance open on Overview: tiles = `GET /v1/assets/overview`, `/v1/coming-up?days=30`, `/v1/activities/summary`, `/v1/maintenance/summary`; a tile or a To do button opens its tab filtered and the list matches the filtered read (`availability=GROUNDED`, `missing=fuel`, `only=open`). The documents tile counts expired papers with those due (`/v1/todo` and `/v1/coming-up`). `--role technician`: Maintenance is the first page, no page names revenue or profit or reads `/v1/finance` (#665). Desktop or `--viewport 390x844` | no |
| `approve-from-panel` | Money waiting view → entry number → record panel (receipt, history) → Approve → entry POSTED, row gone | yes |
| `late-invoice` | as the technician: close VH003's brake repair with "Invoice not received yet" → the order says "Cost to come" and the To do asks for the invoice → Record expense from it with a required reason → it waits for approval at 62,000; signs in as Finance, approves → the flag goes, the actual cost includes it, cross-checked on `GET /v1/work-orders/:id` (#82). Desktop or `--viewport 390x844`, fr and en | yes |
| `work-order-panel-truth` | as the technician: close VH003's brake repair with "Invoice not received yet", record the 62,000 invoice (pending), report a second safety-critical problem; as Finance, the work-order panel's note and footer name that problem as what holds the truck (#588) and its Costs list shows the pending lines marked "Awaiting review", adding up to Actual cost (#612). Captures only, so it records before and after runs for `pnpm verify reel --before` | yes |
| `work-order-costs` | VH001's completed A/C repair. As the DLA cashier (FINANCE on): the /maintenance sheet's Costs list holds the line awaiting review (#642) and one "Recorded in other branches" line (#643), adding up to Actual cost, and so does the vehicle panel. As Direction with FINANCE off: the queue keeps Expected cost and drops Actual cost, and the sheet keeps the estimate (#640). Preconditions in the file header (two expenses via `pnpm verify api`, FINANCE off via the entitlement CLI). Captures only, for `pnpm verify reel --before` | yes |
| `repaired-awaiting-release` | as the technician: VH003 red → Finish the repair → amber "Repair done — waiting for release to service", no release button; as the Administrateur: amber with Release to service → release → green (#92) | yes |
| `record-and-approve-expense` | as the cashier, record a 150,000 XAF expense → sign in as Finance → approve it; after each command the entry's history holds that command's audit event (#153). Run with `--role cashier` | yes |
| `lock-period` | as Direction: Money → Accounting months → lock the newest open month the books hold, then reopen it with a reason; after each, `GET /v1/finance/periods` shows the new status one row version higher (#571) | yes |
| `reverse-entry` | detail → Cancel entry, reason Wrong details → Record again pre-filled → new entry; original REVERSED with its reason | yes |
| `work-order-cost-cancel` | as Finance, a posted work-order cost → Cancel entry → Wrong details, from the Money side panel and from the full page: no Record again, the form says who records it again and Open the work order goes there; each original REVERSED for WRONG_DETAILS, no copy sent (#559). Precondition after a reseed: approve the pending work-order cost as Direction (the flow's header) | yes |
| `vehicle-money-numbers` | September locked first through `lock-period` (header of the flow): VH001 → cancel the September repair from its panel → October's Spending by category nets −85,000 with no share; cancel July's fuel entry with no receipt → July's Missing receipts and the row stop asking for it (#472, #473) | yes |
| `trips` | trips list → a closed trip's detail | no |
| `driver-sheet-expenses` | as a driver (`--role driver` or `passenger-driver`), Record a sheet: Add expense only, no revenue line or switch, then the sheet records with its expense and the trip's money is that expense (#532). Run with `--viewport 390x844`, fr and en | yes |
| `trip-day-filter` | arranges two closed trips on VH001 just after local midnight (Mon 00:30, Tue 00:15 Douala) by the sheet command; the "This week" tile's list shows what the tile counts, and a Monday-only date pick lists the Monday trip, not Tuesday's (#511) | yes |
| `overview-tab` | VH003 opens on Overview; To do first and open, collapses to its count, stays collapsed after a reload (#90) | no (device preference only) |
| `attach-receipt` | upload a PNG receipt through storage → evidence SUPPLIED | yes |
| `picture-preview` | as Finance, after `attach-receipt`: the entry's Receipt tab → "View receipt.png" opens a dialog named after the file with the picture loaded from the slot's storage and a Download button, the row keeps its own download; from VH003's Money panel one Escape closes only the preview, the entry panel stays and focus returns to the row; at `--viewport 390x844` the preview fills the screen (#748) | no |
| `branch-picker` | as the Administrateur on People → App access: Add a user and Patrice's Edit user never tick a branch by themselves; unticking All branches or the only branch leaves nothing ticked with "Choose at least one branch." and the submit disabled; nothing is sent and `GET /v1/members` keeps Patrice on YDE (#742). `--lang en` or `fr` | no |
| `small-ui-744` | by role (#744). Direction: Trucks Overview's km sentence counts the vehicles with km of `GET /v1/assets/usage` and says when the others have no finished trip, the documents tile equals its list, and in French To do says "Mois encore ouvert : novembre 2026". Finance: the fuel form offers no odometer and shows the receipt photo; a saved fill-up's toast sits at the top, clear of the bottom bar at `--viewport 390x844`. Other roles: the odometer is offered | yes (Finance records a fuel entry) |
| `pilot-small-fixes` | as the Administrateur (#775–#780): To do's missing-receipt row opens Money › Entries with as many rows as it says; Export to Excel confirms with the file's name; a rejected work order reads "Rejected" in its block and badge; the fuel form's receipt photo box scrolled into view ends above the sticky footer. Arranges a fuel expense and a rejected work order. `--viewport 390x844` (the phone bug) or desktop | yes |
| `vehicle-warranties` | as the Administrator, on the in-service vehicle with no reading: Details shows no Warranties card; More actions → Add a warranty with a supplier created in place, 100,000 km and a PDF → in force by its dates with "No km reading yet"; 80,000 km in force, 101,000 km limit passed; corrected to 120,000 km → in force, the first version kept; ended with a reason; each step = `GET /v1/assets/:id/warranties` (#767). Desktop or `--viewport 390x844`, fr and en | yes |
| `vehicle-import` | as Admin or Direction (#919): the vehicle list's "…" → Import; an old `.xls` is refused; the sample fleet `01-vehicules-flotte.xlsx` goes through columns, questions, rows ("camion benne" → Truck, a tank of "2 x 300" → 600) and the check, the server saves it, and the result equals `expected.json` (22 vehicles, 724 625 000) and the fleet count of `GET /v1/assets/overview`; the same file again opens the first import. Any other role: no Import and a closed page. Needs a fresh reseed | yes (22 vehicles) |
| `stock-import` | as Admin or Direction (#920), on a freshly seeded slot with Stock switched on: the supplier list's "…" → Import takes `04-fournisseurs-texte-unicode.csv` to 8 suppliers; the item list's takes `03-stock-magasins.xlsx` through the store of each sheet and the count day to 15 lines worth 4 872 900, and the store value grows by exactly that. With Stock off it shows that the page says so, and stops. `--viewport 360x740` | yes |
| `people-papers-import` | as Direction (#921), on a freshly seeded slot: people from the Personnel list, then km readings and vehicle documents from the Import page; each result equals what was confirmed. `--viewport 360x740` | yes |
| `expenses-import` | as Direction (#922), on a freshly seeded slot: a workbook that holds its fuel twice is counted once (90 entries, 17 131 000), then a year with one sheet a month, a date in 2052 and a refund (214 rows, 22 262 000). `--viewport 360x740` | yes |
| `fuel-import` | as Direction (#923), on a freshly seeded slot: the vehicles of `08-tout-ensemble.xlsx` with their tanks, then its fuel sheet, chosen by itself: 40 fills, 6 900 litres, 5 865 000, each an expense in Money on its own day. `--viewport 360x740` | yes |
| `session-end` | as the cashier: an admin PIN reset revokes her token; opening Trucks with it hands the app at least two 401s together (the flow holds the dead token's answers from the reset until the click, so neither the background preload nor the race between answers decides the count, #809), and the session ends once: one write of the stored sessions, one move to sign-in, her token leaves storage, no toast, "Your session has ended. Sign in again."; she signs back in to Trucks, the page she was on; after a second reset on Money, Hervé the technician signs in and lands on his own landing (Maintenance), not on Money, and lands there again after a plain sign-in; a deliberate sign-out keeps no page and shows no notice (#743). Run last: resets clarisse's PIN to her seeded one. `--lang en` or `fr` | yes (two reset-member-pin) |
| `settings` | Branches and People with its two tabs (sidebar rows) against their reads | no |
| `admin-company-settings` | Company settings as an Administrator (#711): the page says the Director and Administrators change it, moves "Posts directly up to" to 150 000, checks the company band moved with no branch exception and the last change names the caller, then puts it back. Run as `admin-yde` (one branch) | yes (two update-approval-threshold, restored) |
| `company-theme` | as the Director: the Dashboard never asks for a theme; Company settings saves Ocean, tries Plum and cancels; a reload wears the company's theme from its first paint; then each theme is saved and photographed on the Dashboard, the trucks list and VH003, light and dark. Ends on ROUTIQ. Run in fr, and with `--viewport 360x780` in en | yes |
| `phone-overflow` | every demo account, every list route plus an open and a closed trip at 390 × 844 in fr and en: no sideways scroll, no control past the right edge, trip number on one line (#183, #395) | no |
| `phone-list-rows` | every module list at 390 px: rows at least 60 px, no card border, no stray " · –"; entries → Filters → pick a status → "Filters (1)" and the rows match `GET /v1/finance/entries?status=POSTED` (#300). Run with `--viewport 390x844` | no |
| `form-fits-viewport` | entry detail → Edit (Sali's pending entry), Reject (pending, as Finance), Reverse (posted, as Finance) at 1440 × 900, 1366 × 768 and 390 × 844 in fr and en: the form's surface, title and submit stay inside the window and the submit is not covered (#470) | no |
| `design-figures` | Home, Money, an entry's detail and Trucks: no visible text in a monospace face or CSS uppercase; fails naming each offender (DS-1, DS-4, #310). Run at 1440 and `--viewport 390x844`, fr and en | no |
| `record-pages` | as Finance: a waiting entry titled by its number with its badge, Approve and Reject in the status block (the phone's bottom bar at 390 px), context column, History tab in the address; a trip closed with gaps names them in the status block, Overview in sections, Legs tab; VH003's header and tabs end Details · History; at most one filled header button and no full-width button on each; the entry is still SUBMITTED after (#662). Desktop or `--viewport 390x844` | no |
| `form-page` | Record a sheet and Register a truck in one FormPage frame (#663): a 760 px column of section cards with their state, "So far" (truck, route, km, revenue, expenses, profit; the truck's identity and papers), "Still missing" links that focus the field, one sticky footer with the main button last; records a sheet (450,000 revenue, 86,000 fuel → profit 364,000) and registers a truck, cross-checked on `GET /v1/activities/:id` and `GET /v1/assets?search=`. At `--viewport 390x844`: one step per section, then a review with So far and the buttons. Run as `admin` | yes |
| `page-frame` | money entry, a trip, a truck, Record a sheet, Register a truck, Company settings and My settings: the page frame's content box has the same width and left edge on all seven, at most 1 200 px, 24 px gutters (16 on a phone), no sideways scroll (#658). Run as `director` at `--viewport 1920x1080`, `1440x900` and `390x844` | no |
| `lazy-routes` | from a cold sign-in, every sidebar place of the role, then a truck's sections: each screen's code loads without a failed request, every page shows its title, and the header, sidebar and phone bottom bar never move or shift while code arrives (#488). Best with `--throttle phone`, at 1440 and `--viewport 390x844` | no |
| `offline-navigation` | after Home settles and the background code fetch ends, the connection drops: every sidebar place still opens with its title and no code request is needed (#488); data waits in its loading skeleton. No service worker yet, so no offline reload | no |
| `chunk-failure` | a screen's code file blocked four ways: a failed background fetch then online (opens, no reload); offline before the fetch reached it (shell stays, translated error with Try again, opens by itself back online); a failed tap online (Try again opens it); a deploy that renamed the files (one reload, never two). Its blocked files and the caught errors in the console are expected (#488) | no |
| `scoped-header` | Douala picked, light and dark, on Home scrolled under the header: header background opaque, `::before` tint at primary 5% covering it at z-index -10, controls win the hit test, header pixels unchanged by scrolling; then all branches: plain header (#57). Checks the run's `--lang` and `--viewport` | no |
| `desktop-fit` | the finance entries list, Trips and the Money waiting view at 1440 × 900 and 1280 × 800, sidebar open, fr and en, as finance, director, admin, cashier and driver: no table scrolls inside its card, no row ⋯ menu past the card's edge, opening the menu doesn't hide the first column, the entries list's sorted column header is on screen (#436, #450) | no |
| `cancel-from-panel` | Money → a posted trip entry's number → the record panel shows "Trip DLA-…" and Cancel entry → the same dialog as the full page, reason Entered twice → original REVERSED with that reason; then a second posted expense, Wrong details → Record again → the new entry shows in the list without a reload (#525, #455) | yes |
| `no-shift` | at 390 × 844 and 1280 × 800, with every API read held 1.5 s: reload Home, tap each sidebar row, open a vehicle; fails on any layout shift in a named region (sidebar, header, notice, board, page), naming region and phase (#494). Home is also measured at 360 × 800 and as a device that never drew it, and the whole page may move less than 0.05 there (#883). Run with `--role director`, then `--role cashier` | no |
| `maintenance-off` | precondition: Maintenance turned off with the vendor CLI (`features/settings.md`). No Maintenance row, no VH001 Maintenance tab or problem/work-order action, DLA-2026-00007 keeps its amount without a work-order link (Money tab and entry page), `/maintenance` and VH001's Maintenance link say the module is not included and the app asks for no maintenance read; `GET /v1/work-orders` → 403 MODULE_DISABLED (#326) | no (the precondition does) |
| `modules-off` | precondition: any modules turned off with the vendor CLI; the flow reads which from `GET /v1/me`. No sidebar row, VH001 section or read of an off module; each of its pages and VH001 sections says "This module is not enabled for your company."; one read per off module → 403 MODULE_DISABLED (#328) | no (the precondition does) |
| `money-refresh` | as Finance, record a 50,000 loading expense: the row shows in Money › Entries and the expenses on both result cards (Money, Home) rise by exactly 50,000, with no page reload, cross-checked on `GET /v1/finance/summary` (#741) | yes |
| `missing-receipt-counts` | arranges three fuel expenses with no receipt, a rejected one and a cancelled one; the To do row gives the number of rows its link opens, and the Entries filter, which shows no number, lists the same entries (#741, #737) | yes |
| `out-of-branch-entry` | Direction records a Yaoundé expense; the Douala cashier opens its address: "does not exist or is outside your branches", no retry (#741). Run with `--role cashier` | yes |
| `excel-export` | Money › Entries → Export to Excel, this month (and the whole list for a driver or cashier); `tools/verify/xlsx-check.py` checks sheet names in the UI language, whole francs, dates, Entries rows = rows on screen, Books rows = the books view, Check B11/B12 = the Money totals (a role with the Money Overview fails when `GET /v1/finance/overview` does not answer 200), the Check formulas as the script writes them from its own column letters, the file name. `VERIFY_EXPORT_DIR` keeps the files (#750). Desktop or `--viewport 390x844` | no |
| `excel-cross-month` | VH001: lock the repair's month, cancel the repair into the next month; the Posted tile drops by its amount, the later month's export holds "Cancellation of entry <n>" and Check B11 = the tile, the earlier one says "Cancelled in <month>" (#750). Run before `locked-month` | yes (a lock, a cancellation) |
| `late-month-hint` | on a fresh seed, locks last month only: the record form says an entry dated in it will be posted in the current month as a late posting, and a current-month date shows no locked-month hint (#782). Run before `locked-month`. `--role finance`, `admin` or `director`, fr or en | yes (a lock) |
| `locked-month` | stands alone on a fresh seed: when missing, records a posted fuel expense today and a last-month one it cancels into this month once last month is locked (`excel-cross-month` leaves the latter, #784), then locks last and this month: the record form warns about a locked date, cancelling an entry is refused PERIOD_LOCKED with where to reopen, the count under Accounting months equals the rows its entries list shows; `--role director` last reopens both months with a reason (#741); a failed run reopens both months | yes (up to two entries, a cancellation, two locks) |
| `refused-work-order` | Direction holds work orders over 100,000, the technician opens a 300,000 one on VH003, the admin rejects it with a reason: the sheet and the vehicle panel open on "Request refused" (reason, Refused by, Refused on), the Rejected filter lists only refused orders = `GET /v1/work-orders?status=REJECTED`, the rows show the reason, maintenance totals end unchanged (#751). Run with `--role admin` | yes (a threshold, a work order) |
| `stock-parts` | Stock › Items and the item picker (#753), as the technician: "oil" keeps "Oil filter" in the list, a name no item has ("Bonabéri trailer belt" and the time) offers "Create item", which creates it and opens it in the side panel; the new item is in the list; in Receive items the picker finds it by "bonaberi" (`GET /v1/inventory-items?q=`) and offers to create a name it does not find; the new item's name in lower case without its accent is refused `INVENTORY_ITEM_NAME_TAKEN` with the translated message. Precondition: the seeded store. Desktop or `--viewport 390x844`, fr or en | yes (a part a run) |
| `stock-receipts` | Receive items and cancel the receipt (#757), as the Administrateur or Direction: find "Oil filter" with "oil", Receive from its side panel (10 at 5 000 into Douala's store, supplier, warranty end); the receipt is in the item's history and its invoice is a posted 50 000 Store purchases expense (`GET /v1/stock/movements/:id`, `GET /v1/finance/entries/:id`); Cancel receipt, Entered twice: the receipt stays, marked cancelled, the cancellation of −10 is listed with it, and the invoice is cancelled in Money. Same precondition as `stock-parts`. Desktop or `--viewport 390x844`, fr or en | yes (a receipt and its cancellation) |
| `stock-issues` | Take items out and return them (#758). Every workshop role: VH003's approved brake repair → Items from the store → Take items out, Oil filter with the store's balance shown → 2; Douala's balance drops by 2 and the issue names the work order and VH003 (`GET /v1/inventory-items/:id`, `…/movements?group=ISSUES`). Except the Technicien: VH003 → Take items out, 5 more than the store holds → warns, saves, flagged `NEGATIVE_BALANCE`; VH003's Money lists each as "Items from the store · Oil filter × n" once at its cost and the company's Money list does not (`GET /v1/finance/entries`); the item's history; Return items 1 from the work order. Precondition: the seeded store. Desktop or `--viewport 390x844`, fr or en | yes (issues and a return) |
| `stock-counts` | Count the store and adjust it with approval (#759). Any role but Direction counts: Stock › Counts → Count an item, Oil filter in Douala, the system says 9, 7 counted → −2; saving without a reason asks for one; Lost → the form says who approves it, and it waits in Stock › Counts with no Approve or Reject for the counter, and Douala stays 9 (`GET /v1/stock/counts`). `--role director` approves the waiting count (counted 7, system 9 at the count and now) → Douala is 7 and the item's history shows −2, Lost, the counter and the approver. Run the counter first, then Direction, on a slot with Stock on and 9 Oil filter in Douala (the flow's header). Desktop or `--viewport 390x844`, fr or en | yes (a count, then its approval) |
| `stock-value` | The store's value and the Movements tab (#760). Direction or the Administrateur: Stock opens on Overview (1 part below zero) → Receive items, Oil filter 10 at 5 000 → store value up by 50 000 → VH003 → Take items out 4 → down by their cost (`GET /v1/stock/summary`) → Items: Oil filter up by 6, Wiper blades −2 flagged, the total is the rows' sum and says it includes 1 part below zero (`GET /v1/stock/levels`) → Below zero → Movements, Taken out (`GET /v1/stock/movements`). The Technicien: Stock opens on Items with no Overview and no amounts; the summary is 403. Precondition: the seeded store, and 2 Wiper blades taken out with none in store (the flow's header). Desktop or `--viewport 390x844`, fr or en | yes (a receipt and an issue) |
| `stock-corrections` | Three wrong stock figures put right (#946, #947, #948), as the Administrateur. Six alternators out at 150 000 with one in store, then 6 received at 120 000 → the one left is worth 120 000, history and Movements › Adjustments say "Value corrected" by +150 000, and it can be taken out. A count of 7 against 8, Lost, while two leave → refused, the form keeps 7, drops the reason and shows 6 in the system → 5, Lost, saved as −1. Cancel receipt with its items already gone says where the stock goes. Cross-checked on `GET /v1/stock/levels`, `/v1/inventory-items/:id/movements` and `/v1/stock/counts`. Arranges its own items, so no reseed. Precondition: the seeded store; `BEFORE=1` records an older build. Desktop or `--viewport 390x844`, fr or en | yes (three items, their movements and a count) |
| `stock-opening` | Opening stock (owner, 2026-12-15), as the Administrateur or Direction: Stock opens on Overview → Items → Wiper blades → Opening stock, 10 at 5 000, no supplier → the item's history shows an "Opening stock" line, 10 × 5 000, no supplier → store value up by 50 000 (`GET /v1/stock/summary`); the line opens with "nothing in Money" (`GET /v1/stock/movements/:id` has no entry) → Money gained no entry (`GET /v1/finance/entries` before and after). Precondition: the seeded store. Desktop or `--viewport 390x844`, fr or en | yes (an opening receipt) |
| `purchase-orders` | Ask to buy and approve (ADR-0017), as the Technicien: 8 tires at 150 000 and 10 filters at 5 000 for Douala wait, with no Approve for whoever asked; the Administrateur approves from Stock › Purchase orders; the Technicien receives 7 good tires, 1 damaged and every filter, and the order is partly received (`GET /v1/purchase-orders/:id`). Precondition: the seeded store. Run with `--role technician` | yes |
| `transfer-orders` | Items from Douala to Yaoundé (ADR-0017), asked by Yaoundé's Administrateur: 2 tires and 4 filters wait; the Administrateur approves; the Technicien dispatches; Yaoundé confirms 3 of the 4 filters and the last stays in transit until Direction settles it as lost (`GET /v1/transfer-orders/:id`). Precondition: the seeded store. Run with `--role admin-yde` | yes |
| `print-copies` | Every printed document (#928): opens each record or list, taps Print and keeps the real PDF in `pdf/` of the run; each sheet is A4, black on white, says "Page 1 of 3", cuts no row and puts frame, amounts and signature boxes where every other document has them, with 45 lines and very long names. `--role technician` checks no hidden amount reaches paper; `--role director` prints under each kind of logo. fr and en, desktop or `--viewport 390x844` | yes |

A DriveScript is a default export `async (ctx) => {}`; see `DriveContext` in `tools/verify/browser.ts`. `ctx` gives `page` (Playwright), `nav`, `shot(label, { caption, highlight })`, `quiet()` (waits for `/v1` traffic to settle), `t(fr, en)` for labels, `log(line)`, `apiGet(path)` as the logged-in user, plus `account`, `lang` and `state`. `caption` is one English sentence saying what the frame proves; `highlight` is a locator the shot outlines, and the reel zooms into it. Copy a flow as a starting point; `approve-from-panel` uses both. Prefer roles and accessible names (`getByRole("button", { name, exact: true })`), scope to a `dialog` or `row` when a name repeats, and look record numbers up through `apiGet` instead of hardcoding them.

For a deliberate refusal, declare it before the action: `ctx.expectRefusal({ status: 409, url: /\/v1\/commands\/register-asset$/ })`. The status must be an integer from 400 to 499; the regular expression matches the full response URL for subsequent responses in this drive. The reel lists matching responses as **Expected refusals** without a red delta and excludes their browser resource errors from **Console errors**. Other console errors, network failures, and unmatched responses remain errors. Raw evidence files and `--strict` keep all errors. This declaration does not assert that the refusal occurred; the flow must still check the response and UI.

`api` prints the status and pretty JSON and never prints the token. Commands take `{ "version": 1, "envelope": { "commandId": "<uuid>", "idempotencyKey": "<unique>", "origin": "HUMAN_UI", "expectedVersion": <n> }, "payload": { ... } }`. Quote paths with `?` in zsh: `pnpm verify api GET '/v1/finance/entries?status=POSTED'`.

`db` runs as the database owner, so row-level security does not hide rows. It refuses anything but one SELECT, WITH, TABLE, VALUES, SHOW or EXPLAIN statement (no writes, no `INTO`, no `FOR UPDATE`, no side-effect functions) and runs the session with `default_transaction_read_only=on`.

## Evidence

Each `drive`, `login` and `api` run writes a new directory, printed on stdout: `.verify/<UTC time>-<command>-s<slot>/`.

- `NN-<label>.png`: full-page screenshots, one per route or `shot()`; `failed-<step>.png` when a step fails.
- `frames/NN-<label>.png`: the same moment at viewport size, for the contact sheet.
- `cast/` with `--reel`: every painted frame as a JPEG and `index.json` with their times.
- `console-errors.txt`: `console.error` and uncaught errors, message plus first app frame.
- `failed-requests.txt`: responses with status 400 or higher and network failures. Requests the app cancels itself (`net::ERR_ABORTED` on navigation) are counted on stdout, not listed.
- `summary.json`: slot, commit, the account the drive signed in as, language, the verdict (`ok`, after `--strict`), each step with PASS/FAIL and URL, the shots with their captions, times, highlight boxes and who was signed in at each (a flow may sign in as someone else; the reel's pane header follows it), and `metrics`: API requests, console errors, failed requests, layout shifts and CLS since the last full load, DOM nodes at the end.
- `drive.webm` with `--video`.
- `request.json` and `response.json` for `api`.
- `up` writes `api.log`, `web.log`, `seed.log` and `compose.log` to its own run directory.

Proof standards:

- Drive the real user path: log in, click through the UI. Do not inject state, call hidden app methods or write to Postgres to create a result. Arranging a precondition through a real command (`pnpm verify api POST /v1/commands/...`) is fine; say so.
- Capture the action and the resulting state, not only the final screen.
- Cross-check side effects with a read: `apiGet` inside the flow, or `pnpm verify api GET ...` and `pnpm verify db "select ..."` after. A toast is not proof.
- Open the screenshots you cite. Report console errors and failed requests even when the drive passes.
- For PR evidence build a reel (below). The long narrated walkthrough (the `review-video` kit) is only for when the owner asks; `--video` here is raw evidence, not a walkthrough.

## Reel

```bash
pnpm verify drive flow:approve-from-panel --role finance --lang en --reel   # records the screen, writes reel.mp4 at the end
pnpm verify reel .verify/<after-run> --before /path/to/base-checkout/.verify/<before-run> --title "What changed (#NN)"
```

A reel is the PR evidence: a 1080p mp4 of the real flow, usually 10 to 25 seconds, plus `reel-sheet.png`, a contact sheet of every shot. `--reel` records every frame the page paints (Chrome screencast, `cast/` in the run directory) and marks each `shot()` as a beat. The reel replays the recording in the app's own fonts and colours (read from `apps/web/src/styles.css`): it plays up to each shot, holds there while the caption shows and the camera eases into the highlight, then moves on, and it ends on the run's counts. Idle stretches longer than 0.6 s play at 0.6 s; the clock above each pane always shows real seconds.

With `--before`, both runs play side by side, synced at each shot (`reel-compare.mp4`), and the end card shows each count before and after. A before run that failed stops at the first screen it never reached, with the reason in red ("Stopped at 31.2 s: couldn't click within 30 s"), and its counts are shown without a win/loss verdict. To get a before run: `git worktree add --detach <dir> origin/develop`, `pnpm install` there, `pnpm verify up --slot <other>` from it, then drive the same flow file by its absolute path from that checkout with `--reel`. The base checkout's `tools/verify` must already record casts; for an older base, copy this checkout's `tools/verify/*.ts` over it first. Remove the extra worktree and `down` its slot afterwards.

Before uploading, open `reel-sheet.png` and pull a few frames out of the mp4 (`ffmpeg -ss 5 -i reel.mp4 -frames:v 1 check.png`) to check the captions match what's on screen. Needs `ffmpeg` on the machine.

## Observe

Drives send real telemetry, and every command lands in the ledger, so a slot is a small field:

```bash
pnpm observe report --slot N            # ledger, refusals, write lag, approval wait, client errors, devices, journeys, vitals, server routes
pnpm observe report --slot N --json     # the same for scripts
```

Use it to read a change's effect on journeys (`command:<name>`, `route:<template>`, `app:usable`) and on server time, and to check a drive caused no client errors. Lab percentiles from a handful of drives are anecdotes; say n when you quote them.

## Cleanup

```bash
pnpm verify down [--slot N]
```

Stops the API and web process groups recorded in the state file (by PID, never by name), runs `docker compose -p routiq-verify-N down -v --remove-orphans`, which removes that slot's containers and its two volumes and nothing else, and deletes `.verify/slots/N/`. It refuses any project name that is not `routiq-verify-N`. Evidence and logs under `.verify/` stay; delete old run directories by hand when you no longer need them. Run `down` after every failed `up` too, so a half-started slot doesn't hold its ports. If `down` warns that a port is still in use, that process was not started by this slot; leave it alone and report it.

Keep the map honest with `/maintain-verification-skill`. The pure parts of the CLI have tests: `pnpm --filter @routiq/tools exec vitest run verify`.
