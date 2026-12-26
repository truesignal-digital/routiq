// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import { expect } from "vitest";
import type { CommandClient } from "../commands/instance.js";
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
