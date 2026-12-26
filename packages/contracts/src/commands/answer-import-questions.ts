import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * One answer for the whole file: a choice's code, or a day as YYYY-MM-DD.
 * `rows` is how many rows the question named on the screen: when that changed
 * since, the command answers IMPORT_CHANGED.
 */
export const answerImportQuestionsPayload = /* @__PURE__ */ (() =>
  z.strictObject({
    importId: z.uuid(),
    answers: z
      .array(z.strictObject({ question: z.string().min(1).max(80), answer: z.string().min(1).max(80), rows: z.number().int().nonnegative().optional() }))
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
