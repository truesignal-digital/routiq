import { describe, expect, it } from "vitest";
import { setImportColumnsCommand } from "./set-import-columns.js";

const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const envelope = {
  commandId: id,
  idempotencyKey: "import-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const accepted = [
  { importId: id, sheets: [{ position: 0, included: true, headerLine: 4 }] },
  { importId: id, sheets: [{ position: 0, included: false, headerLine: null, columns: [{ index: 0, field: null }] }] },
];
const refused = [
  { importId: id, sheets: [] },
  { importId: id, sheets: [{ position: 0, included: true, headerLine: 0 }] },
  { importId: id, sheets: [{ position: -1, included: true, headerLine: 1 }] },
];

describe("set-import-columns", () => {
  const parse = (payload: unknown) =>
    setImportColumnsCommand.safeParse({ name: "set-import-columns", version: 1, envelope, payload }).success;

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
