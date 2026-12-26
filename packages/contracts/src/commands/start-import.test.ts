import { describe, expect, it } from "vitest";
import { startImportCommand } from "./start-import.js";

const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const envelope = {
  commandId: id,
  idempotencyKey: "import-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const accepted = [
  { importId: id, artifactId: id, kind: "VEHICLES" },
];
const refused = [
  { importId: id, artifactId: id, kind: "SHIPS" },
  { importId: id, kind: "VEHICLES" },
];

describe("start-import", () => {
  const parse = (payload: unknown) =>
    startImportCommand.safeParse({ name: "start-import", version: 1, envelope, payload }).success;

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
