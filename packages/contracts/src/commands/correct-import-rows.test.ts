import { describe, expect, it } from "vitest";
import { correctImportRowsCommand } from "./correct-import-rows.js";

const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const envelope = {
  commandId: id,
  idempotencyKey: "import-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const accepted = [
  { importId: id, changes: [{ type: "SAME_WORDS", field: "assetClass", from: "camion benne", to: "TRUCK" }] },
  { importId: id, changes: [{ type: "SAME_WORDS", field: "branch", from: "", to: "DLA" }] },
  { importId: id, changes: [{ type: "CELL", rowId: id, field: "odometer", value: null }] },
  { importId: id, changes: [{ type: "DECISION", rowIds: [id], decision: null }] },
  { importId: id, changes: [{ type: "BRING_BACK", rowId: id, seen: "9f2c" }] },
];
const refused = [
  { importId: id, changes: [{ type: "CELL", rowId: id, field: "odometer", value: "  " }] },
  { importId: id, changes: [{ type: "DECISION", rowIds: [id], decision: "DELETE" }] },
  { importId: id, changes: [{ type: "BRING_BACK", rowId: id }] },
  { importId: id, changes: [{ type: "SAME_WORDS", field: "branch", from: "x", to: "DLA", rowId: id }] },
];

describe("correct-import-rows", () => {
  const parse = (payload: unknown) =>
    correctImportRowsCommand.safeParse({ name: "correct-import-rows", version: 1, envelope, payload }).success;

  it.each(accepted)("accepts what the screens send: %j", (payload) => {
    expect(parse(payload)).toBe(true);
  });

  it.each(refused)("refuses %j", (payload) => {
    expect(parse(payload)).toBe(false);
  });

  it("refuses a key it does not know", () => {
    expect(parse({ ...accepted[0], workspaceId: id })).toBe(false);
  });
});
