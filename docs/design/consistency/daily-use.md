# Daily-use rules

What every page follows so that someone who reads little can use ROUTIQ all day, and so that knowing one page means knowing them all. Decided with the owner's request of 2026-12-25. `CONTEXT.md` still decides words and the mockups here still decide each screen.

## A repair, from the problem to the road

Five steps, always these words, this order and these icons. A screen that shows a problem or a repair shows where it is on them.

| Step | English | French | Icon | Colour |
|---|---|---|---|---|
| Someone said what is wrong | Reported | Signalé | `TriangleAlert` | amber; red when the vehicle can't drive |
| Someone took it | {name} is on it | {name} s'en occupe | the person's initials | blue |
| A repair is open for it | Being repaired | En réparation | `Wrench` | blue |
| The work is finished | Repaired | Réparé | `CircleCheck` | green |
| A manager put it back | Back on the road | Remis en route | `ShieldCheck` | green |

The last step appears only when the problem took the vehicle off the road. A repair above the company's limit shows **Waits for a yes / Attend un accord** between the second and third steps.

**Repair / Réparation** is the process: its steps, buttons and headings say "Plan the repair", "Finish the repair". **Work order / Ordre de travail** is the numbered office record inside it, and keeps its name wherever the record is named, searched, printed or exported: "Work order WO-0003", the list's "Work order" column. A screen shows the plain word first and the record's number under it.

"Is on it" names a person; it reserves nothing. Anyone who may repair can take over a problem or let it go, and planning a repair takes it for whoever plans it.

## Lists

Every list of records uses `DataTable`. No page draws its own table, chips or menu.

1. **Toolbar, left to right:** search, then the one or two filters people use daily, then **Filters** (`more: true`) for the rest, then "…" at the far right with **Export to Excel** and the columns. Status is a filter in the toolbar, never a row of chips above it.
2. **Adding a filter** is one entry in the screen's `filters` array plus its query parameter. Nothing else changes.
3. **The first column opens the record.** The row's "…" holds what can be done to it, with the likely next step first and the destructive one last.
4. **Status is always filled.** A normal record says so ("Active"), so an empty cell never has to be interpreted.
5. **Every list exports** (`exportAs`). The file holds the visible columns of the list as it is filtered, read through the same endpoint as the screen, so it can't hold what the person may not see. Money is a number, a day is a date, a status is its word. A list longer than 5 000 rows asks for a filter. The Money list keeps its own workbook with the Check sheet (#429).

## History

One layout for a vehicle's History tab and for every record's history.

1. **One story, one block.** What belongs together (a problem, its repair, its cost, the return to the road) is one block with its steps inside, newest block first. It starts closed, showing the outcome, the money and the dates.
2. **A line reads who, what, when**: the person's initials, a short past-tense sentence, the time. A change shows the old value struck through, then the new one.
3. **Days are headings.** A code (`DLA-2026-00010`) is small and last.
4. **Filters:** kind, person and dates, in the list toolbar's place and style.

## Less reading

1. State first: icon, short word and colour together, never colour or icon alone.
2. One filled button per view, and it is the next step.
3. Say it once. A sentence that explains what the layout already shows is removed; what is needed only sometimes goes behind the info button.
4. A vehicle or part that has a picture shows it wherever it is named in a list or a header. Without one, its icon.
5. A line of explanation has at most twelve words.
6. Everything works at 360 px, with 44 px targets, in French, which runs about a third longer.

## Tabs

Decided by the owner on 2026-12-25: one hierarchy on every page.

- The first row of tabs on a page is underlined (`TabsList variant="line"`), as on Stock.
- Boxed tabs appear only as a second level, under an underlined row.
- A choice of period counts as tabs: underlined when nothing sits above it (Dashboard), boxed under a module's own tabs (Money overview).
- A filter on a list is not a tab. It stays in the list's toolbar.
