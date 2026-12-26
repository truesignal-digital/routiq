import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { DataTable, type DataTableColumn } from "./data-table";
import { everyPage, everyRow, exportDay, exportMoment } from "./table-export";

const written: { rows: unknown[][]; fileName: string }[] = [];
vi.mock("write-excel-file/browser", () => ({
  default: (rows: ({ value: unknown } | null)[][]) => ({
    toFile: (fileName: string) => {
      written.push({ rows: rows.map((row) => row.map((cell) => cell?.value ?? null)), fileName });
      return Promise.resolve();
    },
  }),
}));

interface Row {
  id: string;
  name: string;
  amount: number;
  secret: string;
}
const rows: Row[] = [
  { id: "1", name: "Akwa Truck Parts", amount: 310000, secret: "note" },
  { id: "2", name: "Bonabéri Pneus", amount: 35000, secret: "note" },
];
const columns: DataTableColumn<Row>[] = [
  { accessorKey: "name", header: "Supplier", meta: { phone: "title" } },
  { accessorKey: "amount", header: "Amount", meta: { phone: "value", label: "Total" } },
  { accessorKey: "secret", header: "Secret", meta: { phone: "hidden", exportValue: false } },
  { id: "day", header: "Day", cell: () => null, meta: { phone: "hidden", exportValue: () => exportDay("2026-12-25") } },
];

beforeEach(async () => {
  await i18n.changeLanguage("en");
  written.length = 0;
});

describe("a table exported to Excel", () => {
  it("writes the visible columns of every row, with numbers and days as such", async () => {
    render(
      <DataTable
        columns={columns}
        data={rows.slice(0, 1)}
        columnVisibility={{}}
        exportAs={{ fileName: "suppliers", loadAll: () => Promise.resolve(rows) }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Export to Excel" }));
    await waitFor(() => expect(written).toHaveLength(1));
    const day = new Date(Date.UTC(2026, 11, 25));
    expect(written[0]?.rows).toEqual([
      ["Supplier", "Total", "Day"],
      ["Akwa Truck Parts", 310000, day],
      ["Bonabéri Pneus", 35000, day],
    ]);
    expect(written[0]?.fileName).toMatch(/^suppliers-\d{4}-\d{2}-\d{2}\.xlsx$/);
  });

  it("leaves the tick boxes and the row's own actions out", async () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        columnVisibility={{}}
        enableRowSelection
        rowActions={() => [{ key: "open", label: "Open", onSelect: () => undefined }]}
        exportAs={{ fileName: "s" }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Export to Excel" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]?.rows[0]).toEqual(["Supplier", "Total", "Day"]);
  });

  it("leaves out a column the person has hidden", async () => {
    render(<DataTable columns={columns} data={rows} columnVisibility={{ amount: false }} exportAs={{ fileName: "s" }} />);
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Export to Excel" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]?.rows[0]).toEqual(["Supplier", "Day"]);
  });

  it("reads every page, and refuses a half-read list", async () => {
    const second = { data: { pages: [{ items: [1] }, { items: [2] }] }, hasNextPage: false, isError: false };
    const query = { data: { pages: [{ items: [1] }] }, hasNextPage: true };
    await expect(everyPage({ ...query, fetchNextPage: () => Promise.resolve(second) })).resolves.toEqual([1, 2]);
    await expect(
      everyPage({ ...query, fetchNextPage: () => Promise.resolve({ ...second, isError: true }) }),
    ).rejects.toThrow("EXPORT_PAGE_FAILED");
  });
});

describe("the rows and values of a file", () => {
  it("counts a screen's own rows, page by page, and refuses to stop halfway", async () => {
    const pages = [{ entries: [1, 2] }, { entries: [3, 4] }];
    const query = {
      data: { pages: pages.slice(0, 1) },
      hasNextPage: true,
      fetchNextPage: () => Promise.resolve({ data: { pages }, hasNextPage: false, isError: false }),
    };
    const odd = (page: { entries: number[] }) => page.entries.filter((entry) => entry % 2 === 1);
    await expect(everyRow(query, odd)).resolves.toEqual([1, 3]);
    const failing = { ...query, fetchNextPage: () => Promise.resolve({ data: query.data, hasNextPage: true, isError: true }) };
    await expect(everyRow(failing, odd)).rejects.toThrow("EXPORT_PAGE_FAILED");
    await expect(everyRow({ ...query, data: undefined }, odd)).rejects.toThrow("EXPORT_PAGE_FAILED");
  });

  it("splits one column into the parts it declares", async () => {
    render(
      <DataTable
        columns={[
          {
            id: "route",
            header: "Route",
            cell: () => "Douala → Yaoundé",
            meta: { phone: "title", exportValue: [{ label: "From", value: () => "Douala" }, { label: "To", value: () => "Yaoundé" }] },
          },
        ]}
        data={rows.slice(0, 1)}
        exportAs={{ fileName: "routes" }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Export to Excel" }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]?.rows).toEqual([["From", "To"], ["Douala", "Yaoundé"]]);
  });

  it("keeps the clock of an instant, to the minute, and nothing for a date it cannot read", () => {
    const at = new Date(2026, 11, 25, 14, 5, 40);
    expect(exportMoment(at.toISOString())).toEqual(new Date(Date.UTC(2026, 11, 25, 14, 5)));
    expect(exportMoment(null)).toBeNull();
    expect(exportMoment("soon")).toBeNull();
  });
});
