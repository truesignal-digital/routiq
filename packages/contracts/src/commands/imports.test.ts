import { describe, expect, it } from "vitest";
import { importResponse, importRowsQuery } from "../reads/imports.js";
import { answerImportQuestionsCommand } from "./answer-import-questions.js";
import { confirmImportCommand } from "./confirm-import.js";
import { correctImportRowsCommand } from "./correct-import-rows.js";
import { discardImportCommand } from "./discard-import.js";
import { setImportColumnsCommand } from "./set-import-columns.js";
import { startImportCommand } from "./start-import.js";

const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const envelope = {
  commandId: id,
  idempotencyKey: "import-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const importId = id;
const seen = { ready: 1, waiting: 0, toFix: 0, existing: 0, leftOut: 0 };

const cases = [
  {
    schema: startImportCommand,
    name: "start-import",
    good: [{ importId, artifactId: id, kind: "VEHICLES" }],
    bad: [{ importId, artifactId: id, kind: "SHIPS" }, { importId, kind: "VEHICLES" }],
  },
  {
    schema: setImportColumnsCommand,
    name: "set-import-columns",
    good: [
      { importId, sheets: [{ position: 0, included: true, headerLine: 4 }] },
      { importId, sheets: [{ position: 0, included: false, headerLine: null, columns: [{ index: 0, field: null }] }] },
    ],
    bad: [
      { importId, sheets: [] },
      { importId, sheets: [{ position: 0, included: true, headerLine: 0 }] },
      { importId, sheets: [{ position: -1, included: true, headerLine: 1 }] },
    ],
  },
  {
    schema: answerImportQuestionsCommand,
    name: "answer-import-questions",
    good: [{ importId, answers: [{ question: "branch", answer: "DLA" }] }],
    bad: [{ importId, answers: [] }, { importId, answers: [{ question: "branch", answer: "" }] }],
  },
  {
    schema: correctImportRowsCommand,
    name: "correct-import-rows",
    good: [
      { importId, changes: [{ type: "SAME_WORDS", field: "assetClass", from: "camion benne", to: "TRUCK" }] },
      { importId, changes: [{ type: "SAME_WORDS", field: "branch", from: "", to: "DLA" }] },
      { importId, changes: [{ type: "CELL", rowId: id, field: "odometer", value: null }] },
      { importId, changes: [{ type: "DECISION", rowIds: [id], decision: null }] },
    ],
    bad: [
      { importId, changes: [{ type: "CELL", rowId: id, field: "odometer", value: "  " }] },
      { importId, changes: [{ type: "DECISION", rowIds: [id], decision: "DELETE" }] },
      { importId, changes: [{ type: "SAME_WORDS", field: "branch", from: "x", to: "DLA", rowId: id }] },
    ],
  },
  {
    schema: confirmImportCommand,
    name: "confirm-import",
    good: [{ importId, seen }],
    bad: [{ importId }, { importId, seen: { ...seen, ready: -1 } }],
  },
  { schema: discardImportCommand, name: "discard-import", good: [{ importId }], bad: [{}] },
];

describe.each(cases)("$name", ({ schema, name, good, bad }) => {
  const parse = (payload: unknown) => schema.safeParse({ name, version: 1, envelope, payload }).success;

  it("accepts what the screens send", () => {
    for (const payload of good) expect(parse(payload)).toBe(true);
  });

  it("refuses the rest, and any key it does not know", () => {
    for (const payload of bad) expect(parse(payload)).toBe(false);
    expect(parse({ ...good[0], workspaceId: id })).toBe(false);
  });
});

describe("import reads", () => {
  it("takes a cursor of sheet and line only", () => {
    expect(importRowsQuery.safeParse({ cursor: "0.51", state: "TO_FIX" }).success).toBe(true);
    expect(importRowsQuery.safeParse({ cursor: "51" }).success).toBe(false);
  });

  it("knows no import that was put away", () => {
    expect(importResponse.shape.status.safeParse("DISCARDED").success).toBe(false);
  });
});
