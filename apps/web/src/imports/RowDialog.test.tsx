// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { CommandClient } from "../commands/instance.js";
import { i18n } from "../i18n/index.js";
import { openSelect } from "../test-select.js";
import { describeCommandForm } from "../test/form-harness.js";
import { IMPORT_ID, importRow, openImport, ROW_ID } from "../test/import.js";
import { RowDialog } from "./RowDialog.js";
import { useImportWrite } from "./useImportWrite.js";
import { useImportWords } from "./words.js";

const record = openImport();

function Host({ client, onClose }: { client: CommandClient; onClose: () => void }) {
  const write = useImportWrite(client, record);
  const words = useImportWords(record.kind, record.fields);
  return <RowDialog record={record} row={importRow()} words={words} write={write} onClose={onClose} />;
}

describeCommandForm("RowDialog", {
  command: "correct-import-rows",
  render: ({ client, onDismiss }) => <Host client={client} onClose={onDismiss} />,
  opened: () => {
    expect(screen.getByRole("heading", { name: "Line 8" })).toBeTruthy();
    // The cell to fix comes first and starts empty: the words of the file are beside it, never guessed at.
    const [first] = screen.getAllByRole("combobox");
    expect(first).toBe(screen.getByLabelText("Type"));
    expect(screen.getByText("In your file: camion benne")).toBeTruthy();
    expect((screen.getByLabelText("Registration number") as HTMLInputElement).value).toBe("LT 482 KB");
  },
  fill: async (user) => {
    await openSelect(user, screen.getByLabelText("Type"));
    await user.click(await screen.findByRole("option", { name: "Truck" }));
  },
  payload: {
    importId: IMPORT_ID,
    changes: [{ type: "CELL", rowId: ROW_ID, field: "assetClass", value: "TRUCK" }],
  },
});

it("lets an optional date nobody can read stay empty", async () => {
  await i18n.changeLanguage("en");
  const submit = vi.fn(async (_submission: { payload: unknown }) => ({ ok: true, status: "COMMITTED" }));
  const dated = openImport({ fields: [...record.fields, { code: "acquisitionDate", type: "date" }] });
  const row = importRow({ original: { acquisitionDate: "30/02/2020" }, issues: [{ field: "acquisitionDate", code: "UNREADABLE" }] });
  function Dated() {
    const write = useImportWrite({ submit } as unknown as CommandClient, dated);
    return <RowDialog record={dated} row={row} words={useImportWords(dated.kind, dated.fields)} write={write} onClose={() => undefined} />;
  }
  render(<QueryClientProvider client={new QueryClient()}><Dated /></QueryClientProvider>);
  expect(screen.getByText("Is not a valid date")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Leave empty" }));
  expect(screen.getByText("Will stay empty in ROUTIQ")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: i18n.t("commands.correct-import-rows.submit") }));
  expect(submit.mock.calls[0]?.[0].payload).toEqual({
    importId: IMPORT_ID,
    changes: [{ type: "CELL", rowId: ROW_ID, field: "acquisitionDate", value: null }],
  });
});
