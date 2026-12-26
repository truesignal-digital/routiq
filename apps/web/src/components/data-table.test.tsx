// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  RowSelectionState,
  SortingState,
  VisibilityState,
} from "@tanstack/react-table";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
} from "./data-table.js";

// Mock react-i18next
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const translations: Record<string, string> = {
        "dataTable.page": "Page {page}",
        "dataTable.actions": "Actions",
        "dataTable.selectedCount": "{count} rows selected",
        "dataTable.selectAll": "Select all",
        "dataTable.selectRow": "Select row",
        "dataTable.view": "View",
        "dataTable.columns": "Columns",
        "dataTable.clearFilters": "Clear filters",
        "dataTable.clearFilter": "Clear filter: {name}",
        "dataTable.listActions": "More options",
        "dataTable.export": "Export to Excel",
        "vehicle.panel.moreActions": "More actions",
        "dataTable.filterAll": "All",
        "dataTable.filterIs": "{name}: {value}",
        "dataTable.rowsPerPage": "Rows per page",
        "dataTable.pageOf": "Page {page} of {pages}",
        "dataTable.firstPage": "Go to first page",
        "dataTable.previousPage": "Go to previous page",
        "dataTable.nextPage": "Go to next page",
        "dataTable.lastPage": "Go to last page",
        "dataTable.filters": "Filters ({count})",
        "dataTable.filtersTitle": "Filters",
        "dataTable.showResults": "Show results",
      };
      const template = translations[key] ?? key;
      return Object.entries(options ?? {}).reduce(
        (message, [name, value]) => message.replace(`{${name}}`, String(value)),
        template,
      );
    },
    i18n: { resolvedLanguage: "en" },
  }),
}));

type Person = {
  name: string;
  email: string;
  internalId: string;
};

const columns: DataTableColumn<Person>[] = [
  {
    accessorKey: "name",
    header: "Name",
    meta: { phone: "title" },
  },
  {
    accessorKey: "email",
    header: "Email",
    meta: { phone: "meta" },
  },
  {
    accessorKey: "internalId",
    header: "Internal ID",
    meta: { phone: "hidden" },
  },
];

const sortableColumns: DataTableColumn<Person>[] = [
  { ...columns[0]!, enableSorting: true },
  ...columns.slice(1),
];

const labelledColumns: DataTableColumn<Person>[] = columns.map((column, index) => ({
  ...column,
  meta: { ...column.meta!, label: ["Full name", "Email address", "Identifier"][index]! },
}));

const data: Person[] = [
  {
    name: "Ada Lovelace",
    email: "ada@example.com",
    internalId: "person-1",
  },
  {
    name: "Grace Hopper",
    email: "grace@example.com",
    internalId: "person-2",
  },
];

function mockDesktop(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

/** The text of each phone-row slot of one kind, in render order. */
function slotText(
  root: HTMLElement,
  slot: "title" | "meta" | "value" | "status",
): string[] {
  return [
    ...root.querySelectorAll(`[data-slot="data-table-row-${slot}"]`),
  ].map((element) => element.textContent ?? "");
}

/** Body rows in render order, read through their first data cell. */
function renderedNames(): string[] {
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]?.textContent ?? "");
}

beforeEach(() => mockDesktop(true));
afterEach(cleanup);

describe("DataTable", () => {
  it("renders rows from columns and data", () => {
    render(<DataTable columns={columns} data={data} />);

    expect(screen.getByRole("columnheader", { name: "Name" })).toBeTruthy();
    expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    expect(screen.getByText("grace@example.com")).toBeTruthy();
  });

  it("asks for the next cursor from the pager, not a load-more button", async () => {
    const onLoadMore = vi.fn();
    render(
      <DataTable
        columns={columns}
        data={data}
        loadMore={{ hasNextPage: true, isFetching: false, onLoadMore, pageSize: 2 }}
      />,
    );

    expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it("renders the empty state when data is empty", () => {
    render(
      <DataTable
        columns={columns}
        data={[]}
        emptyState={<p>No people found.</p>}
      />,
    );

    expect(screen.getByText("No people found.")).toBeTruthy();
  });

  it("renders title and meta fields as a phone list row", () => {
    mockDesktop(false);
    const { container } = render(<DataTable columns={columns} data={[data[0]!]} />);

    expect(screen.queryByRole("table")).toBeNull();
    expect(slotText(container, "title")).toEqual(["Ada Lovelace"]);
    expect(slotText(container, "meta")).toEqual(["ada@example.com"]);
    expect(screen.queryByText("person-1")).toBeNull();
  });

  describe("phone list rows", () => {
    type Entry = {
      entryNumber: string;
      date: string | null;
      vehicle: string | null;
      amount: string;
      status: string;
      note: string;
    };

    const entryColumns: DataTableColumn<Entry>[] = [
      { accessorKey: "status", header: "Status", meta: { phone: "status" } },
      { accessorKey: "amount", header: "Amount", meta: { phone: "value" } },
      { accessorKey: "vehicle", header: "Vehicle", meta: { phone: "meta" } },
      { accessorKey: "entryNumber", header: "Entry", meta: { phone: "title" } },
      {
        accessorKey: "date",
        header: "Date",
        meta: { phone: "meta" },
        // The desktop table prints a dash for a missing date.
        cell: ({ row }) => row.original.date ?? "–",
      },
      { accessorKey: "note", header: "Note", meta: { phone: "hidden" } },
    ];

    const entries: Entry[] = [
      {
        entryNumber: "#14",
        date: "3 Oct",
        vehicle: "VH003",
        amount: "150 000",
        status: "Waiting",
        note: "brake pads",
      },
      {
        entryNumber: "#11",
        date: null,
        vehicle: "VH001",
        amount: "135 000",
        status: "Reversed",
        note: "fuel",
      },
    ];

    function phoneRows(container: HTMLElement) {
      return [...container.querySelectorAll<HTMLElement>('[data-slot="data-table-row"]')];
    }

    it("puts title, value, meta and status in their fixed slots", () => {
      mockDesktop(false);
      const { container } = render(<DataTable columns={entryColumns} data={entries} />);

      const [first] = phoneRows(container);
      expect(slotText(first!, "title")).toEqual(["#14"]);
      expect(slotText(first!, "value")).toEqual(["150 000"]);
      expect(slotText(first!, "meta")).toEqual(["VH003 · 3 Oct"]);
      expect(slotText(first!, "status")).toEqual(["Waiting"]);
      expect(first!.textContent).not.toContain("brake pads");
    });

    it("leaves an empty meta value out with its separator", () => {
      mockDesktop(false);
      const { container } = render(<DataTable columns={entryColumns} data={entries} />);

      const second = phoneRows(container)[1]!;
      expect(slotText(second, "meta")).toEqual(["VH001"]);
      expect(second.textContent).not.toContain("·");
      expect(second.textContent).not.toContain("–");
    });

    it("lets a column swap its desktop cell for plain phone text", () => {
      mockDesktop(false);
      const withText: DataTableColumn<Entry>[] = entryColumns.map((column) =>
        column.header === "Vehicle"
          ? {
              ...column,
              meta: { phone: "meta", phoneText: (entry) => `Truck ${entry.vehicle ?? ""}` },
            }
          : column,
      );
      const { container } = render(<DataTable columns={withText} data={[entries[0]!]} />);

      expect(slotText(container, "meta")).toEqual(["Truck VH003 · 3 Oct"]);
    });

    it("orders a slot by phoneOrder without moving the desktop columns", () => {
      mockDesktop(false);
      const reordered: DataTableColumn<Entry>[] = entryColumns.map((column) =>
        column.header === "Date" ? { ...column, meta: { ...column.meta, phoneOrder: 1 } } : column,
      );
      const { container } = render(<DataTable columns={reordered} data={[entries[0]!]} />);

      expect(slotText(container, "meta")).toEqual(["3 Oct · VH003"]);
    });

    it("cuts the meta line to one, unless a column asks for all of its words", () => {
      mockDesktop(false);
      const line = (columns: DataTableColumn<Entry>[]) => {
        const { container } = render(<DataTable columns={columns} data={[entries[0]!]} />);
        const { className } = container.querySelector('[data-slot="data-table-row-meta"]')!;
        cleanup();
        return className;
      };

      expect(line(entryColumns)).toContain("truncate");
      const wrapping = line(
        entryColumns.map((column) =>
          column.header === "Date" ? { ...column, meta: { ...column.meta, phoneWrap: true } } : column,
        ),
      );
      expect(wrapping).not.toContain("truncate");
      expect(wrapping).not.toContain("nowrap");
    });

    it("divides rows with a line instead of boxing them as cards", () => {
      mockDesktop(false);
      const { container } = render(<DataTable columns={entryColumns} data={entries} />);

      for (const row of phoneRows(container)) {
        expect(row.className).toContain("min-h-15");
        expect(row.className).toContain("border-b");
        expect(row.className).not.toContain("rounded");
        expect(row.className).not.toContain("bg-card");
      }
    });

    it("keeps the title the only way into the row", async () => {
      mockDesktop(false);
      const onRowClick = vi.fn();
      const { container } = render(
        <DataTable
          columns={entryColumns}
          data={entries}
          primaryColumn={{ columnId: "entryNumber" }}
          onRowClick={onRowClick}
        />,
      );

      const first = phoneRows(container)[0]!;
      const buttons = within(first).getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["#14"]);
      await userEvent.click(buttons[0]!);
      expect(onRowClick).toHaveBeenCalledExactlyOnceWith(entries[0]);
    });

    it("ends the row with a 44 px ⋯ menu", () => {
      mockDesktop(false);
      const { container } = render(
        <DataTable
          columns={entryColumns}
          data={entries}
          rowActions={() => [{ key: "open", label: "Open", onSelect: vi.fn() }]}
        />,
      );

      const first = phoneRows(container)[0]!;
      const menu = within(first).getByRole("button", { name: "Actions" });
      expect(first.lastElementChild).toBe(menu);
      expect(menu.className).toContain("size-11");
    });

    // A folded cancellation puts its reason and who/when in the status cell
    // (#478). Before this, the end column kept its intrinsic width and pushed
    // the title to 0 px at 390 px. jsdom has no layout, so this locks the
    // classes that bound the column; the widths themselves were measured in a
    // real browser (PR #512 fix evidence).
    it("caps the end column at half the row body so a long status wraps under it", () => {
      mockDesktop(false);
      const longStatus = `Cancelled. Reason: ${"entered twice with the wrong truck ".repeat(4)}`;
      const { container } = render(
        <DataTable
          columns={entryColumns}
          data={[{ ...entries[0]!, status: longStatus }]}
          rowActions={() => [{ key: "open", label: "Open", onSelect: vi.fn() }]}
        />,
      );

      const row = phoneRows(container)[0]!;
      const body = row.querySelector<HTMLElement>('[data-slot="data-table-row-body"]')!;
      const main = row.querySelector<HTMLElement>('[data-slot="data-table-row-main"]')!;
      const end = row.querySelector<HTMLElement>('[data-slot="data-table-row-end"]')!;
      const value = row.querySelector<HTMLElement>('[data-slot="data-table-row-value"]')!;
      const status = row.querySelector<HTMLElement>('[data-slot="data-table-row-status"]')!;

      // The half is measured without the ⋯ menu: title and end column share a
      // body that the 44 px menu sits beside.
      expect([...body.children]).toEqual([main, end]);
      expect(row.lastElementChild).toBe(within(row).getByRole("button", { name: "Actions" }));
      expect(body.className.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "flex-1"]));
      expect(main.className.split(" ")).toEqual(expect.arrayContaining(["min-w-0", "flex-1"]));
      expect(end.className.split(" ")).toEqual(expect.arrayContaining(["max-w-1/2", "min-w-0"]));
      expect(end.className).not.toContain("shrink-0");
      expect(value.className).toContain("whitespace-nowrap");
      expect(status.className.split(" ")).toEqual(
        expect.arrayContaining([
          "min-w-0",
          "wrap-anywhere",
          "[&_[data-slot=badge]]:whitespace-normal",
          "[&_[data-slot=button]]:whitespace-normal",
          // h-auto lets a wrapped button grow; min-h-11 keeps the 44 px target.
          "[&_[data-slot=button]]:h-auto",
          "[&_[data-slot=button]]:min-h-11",
        ]),
      );
      expect(slotText(row, "title")).toEqual(["#14"]);
    });

    it("pages a keyset read in the phone layout", async () => {
      mockDesktop(false);
      const onLoadMore = vi.fn();
      const { container } = render(
        <DataTable
          columns={entryColumns}
          data={entries}
          loadMore={{ hasNextPage: true, isFetching: false, onLoadMore, pageSize: 1 }}
        />,
      );

      expect(phoneRows(container)).toHaveLength(1);
      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(slotText(phoneRows(container)[0]!, "title")).toEqual(["#11"]);
      expect(onLoadMore).not.toHaveBeenCalled();
    });

    it("pages fully loaded data in the phone layout", async () => {
      mockDesktop(false);
      const { container } = render(
        <DataTable columns={entryColumns} data={entries} pagination={{ defaultPageSize: 1 }} />,
      );

      expect(screen.getByText("Page 1 of 2")).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(screen.getByText("Page 2 of 2")).toBeTruthy();
      expect(slotText(phoneRows(container)[0]!, "title")).toEqual(["#11"]);
    });
  });

  describe("a list that fits on one page", () => {
    it("shows neither a pager nor a count under it", () => {
      render(<DataTable columns={columns} data={data} pagination={{ defaultPageSize: 10 }} />);

      expect(screen.queryByText(/^Page /)).toBeNull();
      expect(screen.queryByRole("combobox", { name: "Rows per page" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Go to next page" })).toBeNull();
    });

    it("keeps the count of what is selected", async () => {
      render(<DataTable columns={columns} data={data} enableRowSelection />);

      expect(screen.getByText("0 rows selected")).toBeTruthy();

      await userEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[0]!);
      expect(screen.getByText("1 rows selected")).toBeTruthy();
    });
  });

  describe("sorting", () => {
    it("toggles order for columns that opt in", async () => {
      render(<DataTable columns={sortableColumns} data={data} />);

      const header = screen.getByRole("columnheader", { name: "Name" });
      const toggle = within(header).getByRole("button");

      await userEvent.click(toggle);
      expect(header.getAttribute("aria-sort")).toBe("ascending");
      expect(renderedNames()).toEqual(["Ada Lovelace", "Grace Hopper"]);

      await userEvent.click(toggle);
      expect(header.getAttribute("aria-sort")).toBe("descending");
      expect(renderedNames()).toEqual(["Grace Hopper", "Ada Lovelace"]);
    });

    it("leaves columns without enableSorting unsortable", () => {
      render(<DataTable columns={sortableColumns} data={data} />);

      const header = screen.getByRole("columnheader", { name: "Email" });
      expect(within(header).queryByRole("button")).toBeNull();
      expect(header.getAttribute("aria-sort")).toBeNull();
    });

    it("starts from defaultSorting when uncontrolled", () => {
      const defaultSorting: SortingState = [{ id: "name", desc: true }];
      render(
        <DataTable
          columns={sortableColumns}
          data={data}
          defaultSorting={defaultSorting}
        />,
      );

      expect(renderedNames()).toEqual(["Grace Hopper", "Ada Lovelace"]);
    });

    it("does not re-sort rows when the parent owns sorting", () => {
      render(
        <DataTable
          columns={sortableColumns}
          data={data}
          sorting={[{ id: "name", desc: true }]}
          onSortingChange={vi.fn()}
        />,
      );

      // Server-owned sorting: the rows keep the order the parent supplied.
      expect(screen.getByRole("columnheader", { name: "Name" }).getAttribute("aria-sort")).toBe(
        "descending",
      );
      expect(renderedNames()).toEqual(["Ada Lovelace", "Grace Hopper"]);
    });

    it("reports sort changes to the parent when controlled", async () => {
      const onSortingChange = vi.fn();
      render(
        <DataTable
          columns={sortableColumns}
          data={data}
          sorting={[]}
          onSortingChange={onSortingChange}
        />,
      );

      const header = screen.getByRole("columnheader", { name: "Name" });
      await userEvent.click(within(header).getByRole("button"));

      expect(onSortingChange).toHaveBeenCalledExactlyOnceWith([
        { id: "name", desc: false },
      ]);
    });
  });

  describe("column visibility", () => {
    it("hides a column's header and cells through the view menu", async () => {
      render(
        <DataTable columns={labelledColumns} data={data} enableColumnVisibility />,
      );

      expect(screen.getByRole("columnheader", { name: "Email" })).toBeTruthy();

      await userEvent.click(screen.getByRole("button", { name: "View" }));
      await userEvent.click(
        await screen.findByRole("menuitemcheckbox", { name: "Email address" }),
      );

      expect(screen.queryByRole("columnheader", { name: "Email" })).toBeNull();
      expect(screen.queryByText("ada@example.com")).toBeNull();
      expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    });

    it("stays hidden unless enabled", () => {
      render(<DataTable columns={labelledColumns} data={data} />);

      expect(screen.queryByRole("button", { name: "View" })).toBeNull();
    });

    // #548: a list is never sorted by a column the viewer cannot see.
    describe("hiding the sorted column", () => {
      const twoSortable: DataTableColumn<Person>[] = labelledColumns.map((column, index) =>
        index < 2 ? { ...column, enableSorting: true } : column,
      );
      const byName: SortingState = [{ id: "name", desc: false }];

      async function sortBy(header: string) {
        const cell = screen.getByRole("columnheader", { name: header });
        await userEvent.click(within(cell).getByRole("button"));
      }

      async function hide(label: string) {
        await userEvent.click(screen.getByRole("button", { name: "View" }));
        await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: label }));
      }

      it("goes back to the default sort when the table owns sorting", async () => {
        render(
          <DataTable
            columns={twoSortable}
            data={[...data].reverse()}
            defaultSorting={byName}
            enableColumnVisibility
          />,
        );
        await sortBy("Email");
        expect(screen.getByRole("columnheader", { name: "Email" }).getAttribute("aria-sort")).toBe(
          "ascending",
        );

        await hide("Email address");

        expect(screen.getByRole("columnheader", { name: "Name" }).getAttribute("aria-sort")).toBe(
          "ascending",
        );
        expect(renderedNames()).toEqual(["Ada Lovelace", "Grace Hopper"]);
      });

      it("asks the parent for the default sort when the screen owns sorting and the visible columns", async () => {
        const onSortingChange = vi.fn();
        function Screen() {
          const [visibility, setVisibility] = useState<VisibilityState>({});
          const [sorting, setSorting] = useState<SortingState>([{ id: "email", desc: true }]);
          return (
            <DataTable
              columns={twoSortable}
              data={data}
              enableColumnVisibility
              columnVisibility={visibility}
              onColumnVisibilityChange={setVisibility}
              sorting={sorting}
              defaultSorting={byName}
              onSortingChange={(next) => {
                onSortingChange(next);
                setSorting(next);
              }}
            />
          );
        }
        render(<Screen />);

        await hide("Email address");

        await waitFor(() => expect(onSortingChange).toHaveBeenCalledExactlyOnceWith(byName));
        expect(screen.getByRole("columnheader", { name: "Name" }).getAttribute("aria-sort")).toBe(
          "ascending",
        );
      });

      it("sorts by the first visible sortable column when the default's column is hidden too", async () => {
        const onSortingChange = vi.fn();
        render(
          <DataTable
            columns={twoSortable}
            data={data}
            sorting={byName}
            defaultSorting={byName}
            onSortingChange={onSortingChange}
            enableColumnVisibility
          />,
        );

        await hide("Full name");

        // Never `[]`: a server read would fall back to its own order, which can be the hidden column.
        await waitFor(() =>
          expect(onSortingChange).toHaveBeenCalledExactlyOnceWith([{ id: "email", desc: false }]),
        );
      });

      it("drops the sort only when no visible column can sort", async () => {
        const onSortingChange = vi.fn();
        render(
          <DataTable
            columns={labelledColumns.map((column, index) =>
              index === 0 ? { ...column, enableSorting: true } : column,
            )}
            data={data}
            sorting={byName}
            defaultSorting={byName}
            onSortingChange={onSortingChange}
            enableColumnVisibility
          />,
        );

        await hide("Full name");

        await waitFor(() => expect(onSortingChange).toHaveBeenCalledExactlyOnceWith([]));
      });

      it("leaves the sort alone when another column is hidden", async () => {
        const onSortingChange = vi.fn();
        render(
          <DataTable
            columns={twoSortable}
            data={data}
            sorting={byName}
            defaultSorting={byName}
            onSortingChange={onSortingChange}
            enableColumnVisibility
          />,
        );

        await hide("Email address");

        expect(onSortingChange).not.toHaveBeenCalled();
      });
    });

    it("renders only one view menu when the table embeds its own", () => {
      render(
        <DataTable columns={labelledColumns} data={data} enableColumnVisibility />,
      );

      expect(screen.getAllByRole("button", { name: "View" })).toHaveLength(1);
    });
  });

  describe("row selection", () => {
    it("selects all then deselects one row without firing onRowClick", async () => {
      const onRowSelectionChange = vi.fn();
      const onRowClick = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          enableRowSelection
          onRowClick={onRowClick}
          onRowSelectionChange={onRowSelectionChange}
        />,
      );

      await userEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
      expect(onRowSelectionChange).toHaveBeenLastCalledWith({ "0": true, "1": true });

      await userEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[1]!);
      const lastSelection = onRowSelectionChange.mock.lastCall?.[0] as RowSelectionState;
      expect(lastSelection["0"]).toBe(true);
      expect(lastSelection["1"]).toBeFalsy();

      expect(onRowClick).not.toHaveBeenCalled();
    });

    it("keeps selection keystrokes clear of the primary trigger", async () => {
      const onRowClick = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          enableRowSelection
          primaryColumn={{ columnId: "name" }}
          onRowClick={onRowClick}
        />,
      );

      const firstCheckbox = screen.getAllByRole("checkbox", { name: "Select row" })[0]!;
      firstCheckbox.focus();
      await userEvent.keyboard(" ");
      expect(onRowClick).not.toHaveBeenCalled();

      // The primary cell is a real button, so Enter on it opens the row.
      screen.getByRole("button", { name: "Ada Lovelace" }).focus();
      await userEvent.keyboard("{Enter}");
      expect(onRowClick).toHaveBeenCalledExactlyOnceWith(data[0]);
    });

    it("starts the phone row with the selection control", async () => {
      mockDesktop(false);
      const onRowSelectionChange = vi.fn();
      const { container } = render(
        <DataTable
          columns={columns}
          data={[data[0]!]}
          enableRowSelection
          onRowSelectionChange={onRowSelectionChange}
        />,
      );

      expect(screen.queryByRole("table")).toBeNull();
      const row = container.querySelector<HTMLElement>('[data-slot="data-table-row"]')!;
      const checkbox = within(row).getByRole("checkbox", { name: "Select row" });
      expect(row.firstElementChild?.contains(checkbox)).toBe(true);
      expect(slotText(container, "title")).toEqual(["Ada Lovelace"]);
      expect(screen.queryByText("person-1")).toBeNull();

      await userEvent.click(checkbox);
      expect(onRowSelectionChange).toHaveBeenLastCalledWith({ "0": true });
      expect(screen.getByText("1 rows selected")).toBeTruthy();
    });
  });

  describe("dashboard-01 table chrome", () => {
    it("pins the header to the top of the scroll container", () => {
      const { container } = render(<DataTable columns={columns} data={data} />);

      const header = container.querySelector("thead");
      expect(header?.className).toContain("sticky");
      expect(header?.className).toContain("top-0");
      expect(header?.className).toContain("bg-muted");
    });

    it("wraps the table in the block's bordered shell", () => {
      const { container } = render(<DataTable columns={columns} data={data} />);

      const shell = container.querySelector('[data-slot="data-table-shell"]');
      expect(shell?.className).toContain("rounded-lg");
      expect(shell?.className).toContain("border");
      expect(shell?.className).toContain("overflow-hidden");
      expect(shell?.querySelector("table")).toBeTruthy();
    });

    it("leaves the phone list unwrapped", () => {
      mockDesktop(false);
      const { container } = render(<DataTable columns={columns} data={data} />);

      expect(container.querySelector("table")).toBeNull();
      expect(container.querySelector('[data-slot="data-table-shell"]')).toBeNull();
    });
  });

  describe("pagination footer", () => {
    const manyPeople: Person[] = Array.from({ length: 12 }, (_, index) => ({
      name: `Person ${String(index).padStart(2, "0")}`,
      email: `person${index}@example.com`,
      internalId: `person-${index}`,
    }));

    it("slices the rows client-side and walks the pages", async () => {
      render(
        <DataTable
          columns={columns}
          data={manyPeople}
          pagination={{ defaultPageSize: 10 }}
        />,
      );

      expect(screen.getByText("Page 1 of 2")).toBeTruthy();
      expect(renderedNames()).toHaveLength(10);
      expect(screen.getByText("Person 00")).toBeTruthy();
      expect(screen.queryByText("Person 10")).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));

      expect(screen.getByText("Page 2 of 2")).toBeTruthy();
      expect(renderedNames()).toHaveLength(2);
      expect(screen.getByText("Person 10")).toBeTruthy();
      expect(screen.queryByText("Person 00")).toBeNull();

      await userEvent.click(
        screen.getByRole("button", { name: "Go to first page" }),
      );
      expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    });

    it("disables the edges of the pager at the ends of the data", async () => {
      render(
        <DataTable
          columns={columns}
          data={manyPeople}
          pagination={{ defaultPageSize: 10 }}
        />,
      );

      expect(
        screen.getByRole("button", { name: "Go to previous page" }).hasAttribute("disabled"),
      ).toBe(true);

      await userEvent.click(screen.getByRole("button", { name: "Go to last page" }));

      expect(
        screen.getByRole("button", { name: "Go to next page" }).hasAttribute("disabled"),
      ).toBe(true);
    });

    it("repaginates when the operator changes the page size", async () => {
      render(
        <DataTable
          columns={columns}
          data={manyPeople}
          pagination={{ defaultPageSize: 10 }}
        />,
      );

      await userEvent.click(screen.getByRole("combobox", { name: "Rows per page" }));
      await userEvent.click(await screen.findByRole("option", { name: "20" }));

      expect(screen.getByText("Page 1 of 1")).toBeTruthy();
      expect(renderedNames()).toHaveLength(12);
    });

    it("keeps the selection count next to the pager", async () => {
      render(
        <DataTable
          columns={columns}
          data={manyPeople}
          enableRowSelection
          pagination={{ defaultPageSize: 10 }}
        />,
      );

      expect(screen.getByText("0 rows selected")).toBeTruthy();
      await userEvent.click(screen.getAllByRole("checkbox", { name: "Select row" })[0]!);
      expect(screen.getByText("1 rows selected")).toBeTruthy();
    });

  });

  describe("keyset pager", () => {
    const manyPeople: Person[] = Array.from({ length: 12 }, (_, index) => ({
      name: `Person ${String(index).padStart(2, "0")}`,
      email: `person${index}@example.com`,
      internalId: `person-${index}`,
    }));

    function keyset(overrides: Partial<{
      hasNextPage: boolean;
      isFetching: boolean;
      onLoadMore: () => void;
    }> = {}) {
      return {
        hasNextPage: false,
        isFetching: false,
        onLoadMore: vi.fn(),
        pageSize: 5,
        ...overrides,
      };
    }

    it("counts up without claiming a total it cannot know", () => {
      render(
        <DataTable columns={columns} data={manyPeople} loadMore={keyset()} />,
      );

      expect(screen.getByText("Page 1")).toBeTruthy();
      expect(screen.queryByText(/of/)).toBeNull();
      // A cursor cannot jump to an end it has never seen.
      expect(screen.queryByRole("button", { name: "Go to first page" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Go to last page" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Rows per page" })).toBeNull();
    });

    it("slices the cache into pages and walks back without refetching", async () => {
      const onLoadMore = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={manyPeople}
          loadMore={keyset({ onLoadMore })}
        />,
      );

      expect(renderedNames()).toHaveLength(5);
      expect(screen.getByText("Person 00")).toBeTruthy();

      // Forward into rows already cached: no fetch.
      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(screen.getByText("Page 2")).toBeTruthy();
      expect(screen.getByText("Person 05")).toBeTruthy();
      expect(screen.queryByText("Person 00")).toBeNull();
      expect(onLoadMore).not.toHaveBeenCalled();

      await userEvent.click(
        screen.getByRole("button", { name: "Go to previous page" }),
      );
      expect(screen.getByText("Page 1")).toBeTruthy();
      expect(screen.getByText("Person 00")).toBeTruthy();
      expect(onLoadMore).not.toHaveBeenCalled();
    });

    it("fetches at the edge of the cache and steps on once the rows land", async () => {
      const onLoadMore = vi.fn();
      const firstPage = manyPeople.slice(0, 5);
      const { rerender } = render(
        <DataTable
          columns={columns}
          data={firstPage}
          loadMore={keyset({ hasNextPage: true, onLoadMore })}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(onLoadMore).toHaveBeenCalledOnce();
      // Still on page 1 — the rows for page 2 do not exist yet.
      expect(screen.getByText("Page 1")).toBeTruthy();

      rerender(
        <DataTable
          columns={columns}
          data={manyPeople.slice(0, 10)}
          loadMore={keyset({ hasNextPage: true, onLoadMore })}
        />,
      );

      await waitFor(() => expect(screen.getByText("Page 2")).toBeTruthy());
      expect(screen.getByText("Person 05")).toBeTruthy();
    });

    it("stops advancing when the server says there is nothing more", async () => {
      render(<DataTable columns={columns} data={manyPeople.slice(0, 10)} loadMore={keyset()} />);

      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(screen.getByText("Page 2")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Go to next page" }).hasAttribute("disabled")).toBe(true);
    });

    it("shows no pager when the first page is all there is", () => {
      render(<DataTable columns={columns} data={manyPeople.slice(0, 5)} loadMore={keyset()} />);

      expect(screen.queryByText("Page 1")).toBeNull();
      expect(screen.queryByRole("button", { name: "Go to next page" })).toBeNull();
    });

    it("holds the pager still while a fetch is in flight", () => {
      render(
        <DataTable
          columns={columns}
          data={manyPeople}
          loadMore={keyset({ hasNextPage: true, isFetching: true })}
        />,
      );

      expect(
        screen.getByRole("button", { name: "Go to next page" }).hasAttribute("disabled"),
      ).toBe(true);
    });

    it("returns to the first page when the filter changes", async () => {
      const onFilterChange = vi.fn();
      const filters: DataTableFilter[] = [
        { columnId: "status", type: "select", placeholder: "Status", options: [
          { value: "A", label: "Alpha" },
        ] },
      ];
      const { rerender } = render(
        <DataTable
          columns={columns}
          data={manyPeople}
          loadMore={keyset()}
          filters={filters}
          filterValues={{}}
          onFilterChange={onFilterChange}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(screen.getByText("Page 2")).toBeTruthy();

      // The rows behind "page 2" are not the same rows once the filter moves.
      rerender(
        <DataTable
          columns={columns}
          data={manyPeople}
          loadMore={keyset()}
          filters={filters}
          filterValues={{ status: "A" }}
          onFilterChange={onFilterChange}
        />,
      );

      await waitFor(() => expect(screen.getByText("Page 1")).toBeTruthy());
    });

    it("returns to the first page when the sort changes", async () => {
      const { rerender } = render(
        <DataTable
          columns={sortableColumns}
          data={manyPeople}
          loadMore={keyset()}
          sorting={[]}
          onSortingChange={vi.fn()}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));
      expect(screen.getByText("Page 2")).toBeTruthy();

      rerender(
        <DataTable
          columns={sortableColumns}
          data={manyPeople}
          loadMore={keyset()}
          sorting={[{ id: "name", desc: true }]}
          onSortingChange={vi.fn()}
        />,
      );

      await waitFor(() => expect(screen.getByText("Page 1")).toBeTruthy());
    });
  });

  describe("row viewer panel", () => {
    const viewer = {
      title: (person: Person) => person.name,
      description: (person: Person) => person.email,
      render: (person: Person) => <p>Internal ID {person.internalId}</p>,
    };

    const primary = { columnId: "name" } as const;

    it("opens from the primary cell with the activated row's detail", async () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={viewer}
        />,
      );

      expect(screen.queryByRole("dialog")).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));

      const drawer = await screen.findByRole("dialog");
      expect(within(drawer).getByText("ada@example.com")).toBeTruthy();
      expect(within(drawer).getByText("Internal ID person-1")).toBeTruthy();
    });

    it("opens from any plain part of the row", async () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={viewer}
        />,
      );

      await userEvent.click(screen.getByText("ada@example.com"));
      expect(within(await screen.findByRole("dialog")).getByText("Internal ID person-1")).toBeTruthy();
    });

    it("announces the primary cell as opening a dialog", () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={viewer}
        />,
      );

      expect(
        screen.getByRole("button", { name: "Ada Lovelace" }).getAttribute("aria-haspopup"),
      ).toBe("dialog");
    });

    it("opens on keyboard activation and closes on Escape", async () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={viewer}
        />,
      );

      screen.getByRole("button", { name: "Grace Hopper" }).focus();
      await userEvent.keyboard("{Enter}");

      const drawer = await screen.findByRole("dialog");
      expect(within(drawer).getByText("grace@example.com")).toBeTruthy();

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("closes from the panel's own close button", async () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={viewer}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));
      await screen.findByRole("dialog");

      await userEvent.click(screen.getByRole("button", { name: "common.close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("hands the row to the full-screen action", async () => {
      const onOpen = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={{
            ...viewer,
            fullScreen: { label: "Open full screen", onOpen },
          }}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));
      await screen.findByRole("dialog");
      await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));

      expect(onOpen).toHaveBeenCalledExactlyOnceWith(data[0]);
    });

    it("opens from the phone row's title", async () => {
      mockDesktop(false);
      render(
        <DataTable
          columns={columns}
          data={[data[0]!]}
          primaryColumn={primary}
          rowViewer={viewer}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));

      expect(await screen.findByRole("dialog")).toBeTruthy();
    });

    it("opens from the phone title when the desktop table opens from another column", async () => {
      mockDesktop(false);
      render(
        <DataTable
          columns={columns}
          data={[data[0]!]}
          primaryColumn={{ columnId: "email" }}
          rowViewer={viewer}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));

      expect(await screen.findByRole("dialog")).toBeTruthy();
    });

    it("puts the row's decisions last in the footer and lets them close the panel", async () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={{
            ...viewer,
            fullScreen: { label: "Open full screen", onOpen: vi.fn() },
            actions: (person, drawer) => (
              <button type="button" onClick={drawer.close}>
                Decide on {person.name}
              </button>
            ),
          }}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));
      const drawer = await screen.findByRole("dialog");
      const footer = drawer.querySelector<HTMLElement>("[data-slot=sheet-footer]");
      const footerButtons = within(footer as HTMLElement).getAllByRole("button");
      expect(footerButtons.at(-1)?.textContent).toBe("Decide on Ada Lovelace");
      // The decision owns the one filled button; full screen steps down.
      expect(
        within(drawer).getByRole("button", { name: "Open full screen" }).className,
      ).not.toContain("bg-primary");

      await userEvent.click(
        within(drawer).getByRole("button", { name: "Decide on Ada Lovelace" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("keeps the steps nobody should take by accident behind the footer's menu", async () => {
      const cancel = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          rowViewer={{ ...viewer, menu: (person) => [{ key: "cancel", label: `Cancel ${person.name}`, destructive: true, onSelect: cancel }] }}
        />,
      );
      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));
      const drawer = await screen.findByRole("dialog");
      expect(within(drawer).queryByText("Cancel Ada Lovelace")).toBeNull();
      await userEvent.click(within(drawer).getByRole("button", { name: "More actions" }));
      await userEvent.click(await screen.findByRole("menuitem", { name: "Cancel Ada Lovelace" }));
      expect(cancel).toHaveBeenCalledOnce();
    });

    it("navigates instead of opening when the screen chose onRowClick", async () => {
      const onRowClick = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          primaryColumn={primary}
          onRowClick={onRowClick}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Ada Lovelace" }));

      expect(onRowClick).toHaveBeenCalledExactlyOnceWith(data[0]);
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  describe("a click anywhere in the row", () => {
    const withControl: DataTableColumn<Person>[] = [
      columns[0]!,
      columns[1]!,
      {
        id: "call",
        header: "Call",
        cell: ({ row }) => (
          <span>
            <a href="#call">Call {row.original.name}</a>
            <button type="button">Write to {row.original.name}</button>
          </span>
        ),
        meta: { phone: "hidden" },
      },
    ];
    const open = (over: Partial<Parameters<typeof DataTable<Person>>[0]> = {}, opens = true) => {
      const onRowClick = vi.fn();
      render(
        <DataTable
          columns={withControl}
          data={data}
          primaryColumn={{ columnId: "name" }}
          {...(opens && { onRowClick })}
          {...(over as object)}
        />,
      );
      return onRowClick;
    };
    const rowOf = (name: string) => screen.getByText(name).closest("tr")!;

    it("opens the row, once, from a plain cell or from its name", async () => {
      const onRowClick = open();
      expect(rowOf("Ada Lovelace").className).toContain("cursor-pointer");
      await userEvent.click(screen.getByText("ada@example.com"));
      expect(onRowClick).toHaveBeenCalledExactlyOnceWith(data[0]);
      await userEvent.click(screen.getByRole("button", { name: "Grace Hopper" }));
      expect(onRowClick).toHaveBeenCalledTimes(2);
      expect(onRowClick).toHaveBeenLastCalledWith(data[1]);
    });

    it("leaves the controls in the row to themselves", async () => {
      const onSelect = vi.fn();
      const onRowClick = open({
        enableRowSelection: true,
        rowActions: () => [{ key: "retire", label: "Retire", onSelect }],
      });
      await userEvent.click(screen.getByRole("link", { name: "Call Ada Lovelace" }));
      await userEvent.click(screen.getByRole("button", { name: "Write to Ada Lovelace" }));
      const row = rowOf("Ada Lovelace");
      const tick = within(row).getByRole("checkbox");
      await userEvent.click(tick);
      // Just beside the tick box is a missed tick, not a wish to leave the list.
      await userEvent.click(tick.closest("td")!);
      await userEvent.click(within(row).getByRole("button", { name: "Actions" }));
      // The menu is drawn at the end of the page, yet React sends its clicks through the row.
      await userEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
      expect(onSelect).toHaveBeenCalledOnce();
      expect(onRowClick).not.toHaveBeenCalled();
    });

    it("does not open while text is being selected to copy", async () => {
      const onRowClick = open();
      const cell = screen.getByText("ada@example.com");
      await userEvent.pointer([
        { keys: "[MouseLeft>]", target: cell, offset: 0 },
        { target: cell, offset: 5 },
        { keys: "[/MouseLeft]", target: cell, offset: 5 },
      ]);
      expect(window.getSelection()?.toString()).toBe("ada@e");
      expect(onRowClick).not.toHaveBeenCalled();
      window.getSelection()?.removeAllRanges();
    });

    it("keeps one tab stop per row and the row's own role", () => {
      open({ columns });
      const row = rowOf("Ada Lovelace");
      expect(row.getAttribute("role")).toBeNull();
      expect(row.hasAttribute("tabindex")).toBe(false);
      expect(within(row).getAllByRole("button")).toHaveLength(1);
    });

    it("shows no pointer and no hover tone where nothing opens", () => {
      open({}, false);
      expect(rowOf("Ada Lovelace").className).not.toContain("cursor-pointer");
      expect(rowOf("Ada Lovelace").className).toContain("hover:bg-transparent");
    });

    it("leaves a row with no record behind it as plain text", async () => {
      const onRowClick = open({
        primaryColumn: { columnId: "name", opens: (person) => person.internalId !== "person-2" },
      });
      expect(screen.queryByRole("button", { name: "Grace Hopper" })).toBeNull();
      expect(rowOf("Grace Hopper").className).not.toContain("cursor-pointer");
      await userEvent.click(screen.getByText("grace@example.com"));
      expect(onRowClick).not.toHaveBeenCalled();
      await userEvent.click(screen.getByText("ada@example.com"));
      expect(onRowClick).toHaveBeenCalledExactlyOnceWith(data[0]);
    });
  });

  describe("primary column", () => {
    it("pins itself first among the data columns", () => {
      render(
        <DataTable
          columns={labelledColumns}
          data={data}
          primaryColumn={{ columnId: "email" }}
        />,
      );

      expect(
        screen.getAllByRole("columnheader").map((header) => header.textContent),
      ).toEqual(["Email", "Name", "Internal ID"]);
    });

    it("cannot be hidden — it is the only way into a row", async () => {
      render(
        <DataTable
          columns={labelledColumns}
          data={data}
          primaryColumn={{ columnId: "name" }}
          enableColumnVisibility
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "View" }));

      const items = (await screen.findAllByRole("menuitemcheckbox")).map(
        (item) => item.textContent,
      );
      expect(items).not.toContain("Full name");
      expect(items).toContain("Email address");
    });

    it("stays plain text when no activation is configured", () => {
      render(
        <DataTable columns={columns} data={data} primaryColumn={{ columnId: "name" }} />,
      );

      expect(screen.queryByRole("button", { name: "Ada Lovelace" })).toBeNull();
      expect(screen.getByText("Ada Lovelace")).toBeTruthy();
    });
  });

  describe("row actions", () => {
    it("fires the chosen action with its row", async () => {
      const onSelect = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          rowActions={(person) => [
            { key: "reverse", label: `Reverse ${person.name}`, onSelect },
          ]}
        />,
      );

      const menus = screen.getAllByRole("button", { name: "Actions" });
      expect(menus).toHaveLength(2);

      await userEvent.click(menus[1]!);
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Reverse Grace Hopper" }),
      );

      expect(onSelect).toHaveBeenCalledExactlyOnceWith(data[1]);
    });

    it("offers no menu for a row with nothing to do", () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          rowActions={(person) =>
            person.name === "Ada Lovelace"
              ? [{ key: "edit", label: "Edit", onSelect: vi.fn() }]
              : []
          }
        />,
      );

      // Role gating is the screen's business; the table just renders what it gets.
      expect(screen.getAllByRole("button", { name: "Actions" })).toHaveLength(1);
    });

    it("keeps its column out of the view menu", async () => {
      render(
        <DataTable
          columns={labelledColumns}
          data={data}
          rowActions={() => [{ key: "edit", label: "Edit", onSelect: vi.fn() }]}
          enableColumnVisibility
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "View" }));

      const items = (await screen.findAllByRole("menuitemcheckbox")).map(
        (item) => item.textContent,
      );
      expect(items).toEqual(["Full name", "Email address", "Identifier"]);
    });

    it("keeps a long action label on one line instead of squeezing it to the ⋯ button's width", async () => {
      render(
        <DataTable
          columns={columns}
          data={[data[0]!]}
          rowActions={() => [
            { key: "reverse", label: "Contre-passer l'écriture", onSelect: vi.fn() },
          ]}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Actions" }));
      const item = await screen.findByRole("menuitem", {
        name: "Contre-passer l'écriture",
      });
      const popup = item.closest<HTMLElement>('[data-slot="dropdown-menu-content"]');

      // jsdom has no layout, so the guard pins the classes that decide wrapping.
      expect(popup?.className).not.toContain("w-(--anchor-width)");
      expect(popup?.className).toContain("w-max");
      expect(popup?.className).toContain("max-w-");
      expect(within(item).getByText("Contre-passer l'écriture").className).toContain(
        "truncate",
      );
    });

    it("puts the menu at the end of the phone row", () => {
      mockDesktop(false);
      render(
        <DataTable
          columns={columns}
          data={[data[0]!]}
          rowActions={() => [{ key: "edit", label: "Edit", onSelect: vi.fn() }]}
        />,
      );

      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.getByRole("button", { name: "Actions" })).toBeTruthy();
    });
  });

  describe("filter toolbar", () => {
    const filters: DataTableFilter[] = [
      { columnId: "q", type: "search", placeholder: "Search people" },
      {
        columnId: "status",
        type: "select",
        placeholder: "Status",
        options: [
          { value: "DRAFT", label: "Draft" },
          { value: "POSTED", label: "Counted" },
        ],
      },
    ];

    it("emits one debounced change for a search filter and never filters rows itself", async () => {
      const onFilterChange = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          filters={filters}
          filterValues={{}}
          onFilterChange={onFilterChange}
          searchDebounceMs={100}
        />,
      );

      await userEvent.type(screen.getByLabelText("Search people"), "ada");
      expect(onFilterChange).not.toHaveBeenCalled();

      await waitFor(() =>
        expect(onFilterChange).toHaveBeenLastCalledWith({ q: "ada" }),
      );
      // Three keystrokes, one emitted change.
      expect(onFilterChange).toHaveBeenCalledOnce();
      // The parent still owns the data, so both rows remain on screen.
      expect(renderedNames()).toEqual(["Ada Lovelace", "Grace Hopper"]);
    });

    it("emits immediately for a select filter", async () => {
      const onFilterChange = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          filters={filters}
          filterValues={{}}
          onFilterChange={onFilterChange}
        />,
      );

      await userEvent.click(screen.getByRole("combobox", { name: "Status" }));
      await userEvent.click(await screen.findByRole("option", { name: "Draft" }));

      expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({ status: "DRAFT" });
      expect(renderedNames()).toEqual(["Ada Lovelace", "Grace Hopper"]);
    });

    it("offers a clear action only while a filter is set", async () => {
      const onFilterChange = vi.fn();
      const { rerender } = render(
        <DataTable
          columns={columns}
          data={data}
          filters={filters}
          filterValues={{}}
          onFilterChange={onFilterChange}
        />,
      );

      expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();

      rerender(
        <DataTable
          columns={columns}
          data={data}
          filters={filters}
          filterValues={{ status: "DRAFT" }}
          onFilterChange={onFilterChange}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
      expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({});
    });

    it("stays reachable when a filter yields no rows", () => {
      render(
        <DataTable
          columns={columns}
          data={[]}
          filters={filters}
          filterValues={{ q: "nobody" }}
          onFilterChange={vi.fn()}
          emptyState={<p>No people found.</p>}
        />,
      );

      expect(screen.getByLabelText("Search people")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
      expect(screen.getByText("No people found.")).toBeTruthy();
    });

    it("keeps the export menu in place beside the filters while the rows load, with nothing to export yet", async () => {
      const list = (rows: typeof data) => (
        <DataTable columns={columns} data={rows} filters={filters} onFilterChange={vi.fn()} exportAs={{ fileName: "people" }} />
      );
      const { rerender } = render(list([]));
      await userEvent.click(screen.getByRole("button", { name: "More options" }));
      expect((await screen.findByRole("menuitem", { name: "Export to Excel" })).getAttribute("aria-disabled")).toBe("true");

      rerender(list(data));
      expect(screen.getByRole("menuitem", { name: "Export to Excel" }).getAttribute("aria-disabled")).not.toBe("true");
    });

    it("keeps search first and puts what comes after two daily filters behind the button", () => {
      render(
        <DataTable
          columns={columns}
          data={data}
          filters={[
            ...["Status", "Team", "Site"].map((name) => ({
              columnId: name,
              type: "select" as const,
              placeholder: name,
              options: [{ value: "A", label: "Alpha" }],
            })),
            filters[0]!,
          ]}
          filterValues={{ Status: "A" }}
          onFilterChange={vi.fn()}
        />,
      );

      const search = screen.getByLabelText("Search people");
      const boxes = screen.getAllByRole("combobox");
      expect(boxes.map((box) => box.textContent)).toEqual([expect.stringContaining("Status: Alpha"), expect.stringContaining("Team")]);
      expect(search.compareDocumentPosition(boxes[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.getByRole("button", { name: "Filters (0)" })).toBeTruthy();
    });

    it("names the choice in force on a list that opens on a part of itself", async () => {
      const onFilterChange = vi.fn();
      const open: DataTableFilter = {
        columnId: "status",
        type: "select",
        placeholder: "Status",
        defaultValue: "OPEN",
        options: [
          { value: "OPEN", label: "Open" },
          { value: "ALL", label: "Every one" },
        ],
      };
      const { rerender } = render(
        <DataTable columns={columns} data={data} filters={[open]} filterValues={{}} onFilterChange={onFilterChange} />,
      );
      expect(screen.getByRole("combobox").textContent).toContain("Status: Open");
      expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
      await userEvent.click(screen.getByRole("combobox"));
      expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["Open", "Every one"]);
      await userEvent.click(screen.getByRole("option", { name: "Every one" }));
      expect(onFilterChange).toHaveBeenLastCalledWith({ status: "ALL" });

      rerender(
        <DataTable columns={columns} data={data} filters={[open]} filterValues={{ status: "ALL" }} onFilterChange={onFilterChange} />,
      );
      await userEvent.click(screen.getByRole("combobox"));
      await userEvent.click(await screen.findByRole("option", { name: "Open" }));
      expect(onFilterChange).toHaveBeenLastCalledWith({});
    });

    it("says that starting choice on a phone too, with nothing to take off", () => {
      mockDesktop(false);
      render(
        <DataTable
          columns={columns}
          data={data}
          filters={[{ columnId: "status", type: "select", placeholder: "Status", defaultValue: "OPEN", options: [{ value: "OPEN", label: "Open" }] }]}
          filterValues={{}}
          onFilterChange={vi.fn()}
        />,
      );
      expect(screen.getByText("Status: Open")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Status: Open/ })).toBeNull();
    });

    it("shows what a link narrowed the list to, with the way out", async () => {
      const onFilterChange = vi.fn();
      render(
        <DataTable
          columns={columns}
          data={data}
          filters={[{ columnId: "supplier", type: "link", chosen: "Akwa Truck Parts" }]}
          filterValues={{ supplier: "x" }}
          onFilterChange={onFilterChange}
        />,
      );
      expect(screen.queryByRole("button", { name: "Filters (0)" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Clear filter: Akwa Truck Parts" }));
      expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({});
    });

    describe("with filters few people use", () => {
      const withMore: DataTableFilter[] = [
        { columnId: "q", type: "search", placeholder: "Search people" },
        { ...filters[1]!, more: true },
        { columnId: "left", type: "toggle", more: true, value: "YES", label: "Left the company" },
      ];

      it("keeps them behind one button, with their names above them", async () => {
        const onFilterChange = vi.fn();
        render(
          <DataTable columns={columns} data={data} filters={withMore} filterValues={{}} onFilterChange={onFilterChange} />,
        );

        expect(screen.getByLabelText("Search people")).toBeTruthy();
        expect(screen.queryByRole("combobox")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Filters (0)" }));
        await userEvent.click(await screen.findByRole("combobox", { name: "Status" }));
        await userEvent.click(await screen.findByRole("option", { name: "Draft" }));
        expect(onFilterChange).toHaveBeenLastCalledWith({ status: "DRAFT" });
        await userEvent.click(screen.getByRole("checkbox", { name: "Left the company" }));
        expect(onFilterChange).toHaveBeenLastCalledWith({ left: "YES" });
      });

      it("names each one that is on beside the button, and clears it from there", async () => {
        const onFilterChange = vi.fn();
        render(
          <DataTable
            columns={columns}
            data={data}
            filters={withMore}
            filterValues={{ q: "ada", status: "POSTED", left: "YES" }}
            onFilterChange={onFilterChange}
          />,
        );

        expect(screen.getByRole("button", { name: "Filters (2)" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Clear filter: Left the company" })).toBeTruthy();
        await userEvent.click(screen.getByRole("button", { name: "Clear filter: Status: Counted" }));
        expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({ q: "ada", left: "YES" });
      });
    });

    describe("with something to do to the whole list", () => {
      it("keeps it and the columns in one menu", async () => {
        const onSelect = vi.fn();
        render(
          <DataTable
            columns={columns}
            data={data}
            enableColumnVisibility
            listActions={[{ key: "export", label: "Export to Excel", onSelect }]}
          />,
        );

        expect(screen.queryByRole("button", { name: "View" })).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "More options" }));
        expect((await screen.findAllByRole("menuitemcheckbox")).length).toBeGreaterThan(0);
        await userEvent.click(screen.getByRole("menuitem", { name: "Export to Excel" }));
        expect(onSelect).toHaveBeenCalledOnce();
      });

      it("says what is running, and can't start it twice", async () => {
        render(
          <DataTable
            columns={columns}
            data={data}
            listActions={[
              { key: "export", label: "Export to Excel", onSelect: vi.fn(), busy: "Preparing the file…" },
            ]}
          />,
        );

        await userEvent.click(screen.getByRole("button", { name: "Preparing the file…" }));
        const item = await screen.findByRole("menuitem", { name: "Export to Excel" });
        expect(item.getAttribute("aria-disabled")).toBe("true");
      });

      it("stands beside the Filters button on a phone, without the columns", async () => {
        mockDesktop(false);
        render(
          <DataTable
            columns={columns}
            data={data}
            enableColumnVisibility
            filters={filters}
            filterValues={{}}
            onFilterChange={vi.fn()}
            listActions={[{ key: "export", label: "Export to Excel", onSelect: vi.fn() }]}
          />,
        );

        expect(screen.getByRole("button", { name: "Filters (0)" })).toBeTruthy();
        await userEvent.click(screen.getByRole("button", { name: "More options" }));
        expect(await screen.findByRole("menuitem", { name: "Export to Excel" })).toBeTruthy();
        expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
      });
    });

    describe("on a phone", () => {
      const threeFilters: DataTableFilter[] = [
        ...filters,
        {
          columnId: "team",
          type: "select",
          placeholder: "Team",
          options: [{ value: "OPS", label: "Operations" }],
        },
      ];

      it("keeps the search in view, and the rest behind one button that counts them", async () => {
        const onFilterChange = vi.fn();
        mockDesktop(false);
        render(
          <DataTable
            columns={columns}
            data={data}
            filters={threeFilters}
            filterValues={{ q: "ada", status: "DRAFT" }}
            onFilterChange={onFilterChange}
          />,
        );

        expect(screen.getByLabelText("Search people")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
        // No other control stacks above the first row: what is on reads as words.
        expect(screen.queryByRole("combobox")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Clear filter: Status: Draft" }));
        expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({ q: "ada" });
      });

      it("opens a bottom sheet with the same controls and a clear action", async () => {
        mockDesktop(false);
        const onFilterChange = vi.fn();
        render(
          <DataTable
            columns={columns}
            data={data}
            filters={threeFilters}
            filterValues={{ status: "DRAFT" }}
            onFilterChange={onFilterChange}
          />,
        );

        await userEvent.click(screen.getByRole("button", { name: "Filters (1)" }));
        const sheet = await screen.findByRole("dialog");

        expect(within(sheet).getByRole("combobox", { name: "Status" })).toBeTruthy();
        expect(within(sheet).getByRole("combobox", { name: "Team" })).toBeTruthy();
        // Clear before the action that closes the sheet: submit goes last.
        const footer = within(sheet).getAllByRole("button").slice(-2);
        expect(footer.map((button) => button.textContent)).toEqual([
          "Clear filters",
          "Show results",
        ]);

        await userEvent.click(within(sheet).getByRole("button", { name: "Clear filters" }));
        expect(onFilterChange).toHaveBeenCalledExactlyOnceWith({});
      });

      it("keeps the filters button when a filter empties the list", () => {
        mockDesktop(false);
        render(
          <DataTable
            columns={columns}
            data={[]}
            filters={filters}
            filterValues={{ q: "nobody", status: "DRAFT" }}
            onFilterChange={vi.fn()}
            emptyState={<p>No people found.</p>}
          />,
        );

        expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
        expect(screen.getByText("No people found.")).toBeTruthy();
      });
    });
  });
});
