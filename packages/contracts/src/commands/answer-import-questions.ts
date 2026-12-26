import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * One answer for the whole file: a choice's code, or a day as YYYY-MM-DD.
 * `seen` comes from the question, when it is about a set of rows: when what the
 * person was shown changed since, the command answers IMPORT_CHANGED.
 */
export const answerImportQuestionsPayload = /* @__PURE__ */ (() =>
  z.strictObject({
    importId: z.uuid(),
    answers: z
      .array(z.strictObject({ question: z.string().min(1).max(80), answer: z.string().min(1).max(80), seen: z.string().min(1).max(80).optional() }))
      .min(1)
      .max(50),
  }))();

export const answerImportQuestionsCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("answer-import-questions"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: answerImportQuestionsPayload,
  }))();

export type AnswerImportQuestionsPayload = z.infer<typeof answerImportQuestionsPayload>;
