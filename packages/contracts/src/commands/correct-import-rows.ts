import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

const field = /* @__PURE__ */ (() => z.string().min(1).max(80))();
const value = /* @__PURE__ */ (() => z.string().trim().min(1).max(500))();

/**
 * What the person decided about the rows. The file's own cells stay as they
 * were; a correction is kept beside them.
 */
export const correctImportRowsPayload = /* @__PURE__ */ (() =>
  z.strictObject({
    importId: z.uuid(),
    changes: z
      .array(
        z.discriminatedUnion("type", [
          /** Every row that says `from` there and cannot be used as it stands. An empty `from` means an empty cell, a null `to` empties the cells. */
          z.strictObject({ type: z.literal("SAME_WORDS"), field, from: z.string().max(5000), to: value.nullable() }),
          /** One row. Null empties the cell. */
          z.strictObject({ type: z.literal("CELL"), rowId: z.uuid(), field, value: value.nullable() }),
          /** Null gives the row back to the normal rules. */
          z.strictObject({
            type: z.literal("DECISION"),
            rowIds: z.array(z.uuid()).min(1).max(2000),
            decision: z.enum(["IMPORT", "SKIP"]).nullable(),
          }),
          /** One row that an answer leaves out. When what it was compared with changed since `seen` was read, the command answers IMPORT_CHANGED. */
          z.strictObject({ type: z.literal("BRING_BACK"), rowId: z.uuid(), seen: z.string().min(1).max(80) }),
        ]),
      )
      .min(1)
      .max(200),
  }))();

export const correctImportRowsCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("correct-import-rows"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: correctImportRowsPayload,
  }))();

export type CorrectImportRowsPayload = z.infer<typeof correctImportRowsPayload>;
