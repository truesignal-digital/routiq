import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.js";
import { DataTable, type DataTableColumn } from "./data-table";
import { everyPage, exportDay } from "./table-export";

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
