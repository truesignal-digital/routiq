import { describe, expect, it } from "vitest";
import { answerImportQuestionsCommand } from "./answer-import-questions.js";

const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const envelope = {
  commandId: id,
  idempotencyKey: "import-1",
  origin: "HUMAN_UI",
  sourceArtifactIds: [],
  expectedVersion: 1,
};
const accepted = [
  { importId: id, answers: [{ question: "branch", answer: "DLA" }] },
  { importId: id, answers: [{ question: "repeats", answer: "INCLUDE", seen: "4f1c0a9be2d37c58" }] },
];
const refused = [
  { importId: id, answers: [] },
  { importId: id, answers: [{ question: "branch", answer: "" }] },
  { importId: id, answers: [{ question: "repeats", answer: "INCLUDE", seen: "" }] },
];

describe("answer-import-questions", () => {
  const parse = (payload: unknown) =>
    answerImportQuestionsCommand.safeParse({ name: "answer-import-questions", version: 1, envelope, payload }).success;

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
