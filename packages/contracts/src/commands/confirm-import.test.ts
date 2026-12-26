import { describe, expect, it } from "vitest";
import { confirmImportCommand } from "./confirm-import.js";

const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const envelope = {
  commandId: id,
  idempotencyKey: "import-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const seen = { ready: 1, waiting: 0, toFix: 0, existing: 0, leftOut: 0 };
const accepted = [
  { importId: id, seen },
];
const refused = [
  { importId: id },
  { importId: id, seen: { ...seen, ready: -1 } },
];

describe("confirm-import", () => {
  const parse = (payload: unknown) =>
    confirmImportCommand.safeParse({ name: "confirm-import", version: 1, envelope, payload }).success;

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
