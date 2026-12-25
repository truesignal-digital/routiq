import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { vi } from "vitest";
import { i18n } from "../i18n/index.js";

type Cell = string | number | Date | null;
const files: { name: string; cells: Cell[][] }[] = [];

vi.doMock("write-excel-file/browser", () => ({
  default: (rows: ({ value: Cell } | null)[][]) => ({
    toFile: (name: string) => {
      files.push({ name, cells: rows.map((row) => row.map((cell) => cell?.value ?? null)) });
      return Promise.resolve();
    },
  }),
}));

/** Exports the list on screen from its "…" menu, and reads back what the file holds. */
export async function exportedFile(user: UserEvent): Promise<{ name: string; headings: Cell[]; rows: Cell[][] }> {
  const before = files.length;
  await user.click(screen.getByRole("button", { name: i18n.t("dataTable.listActions") }));
  await user.click(await screen.findByRole("menuitem", { name: i18n.t("dataTable.export") }));
  await waitFor(() => {
    if (files.length === before) throw new Error("No file was written.");
  });
  const { name, cells } = files.at(-1) ?? { name: "", cells: [] };
  const [headings = [], ...rows] = cells;
  return { name, headings, rows };
}
