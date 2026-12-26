import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/**
 * Says which sheets to read, where their headings are and what each column
 * means. A sheet left out keeps what it had. Without `columns`, a new heading
 * line is matched again from its own words.
 */
export const setImportColumnsPayload = /* @__PURE__ */ (() =>
  z.strictObject({
    importId: z.uuid(),
    sheets: z
      .array(
        z.strictObject({
          position: z.number().int().nonnegative(),
          included: z.boolean(),
          headerLine: z.number().int().positive().nullable(),
          columns: z
            .array(z.strictObject({ index: z.number().int().nonnegative(), field: z.string().min(1).max(80).nullable() }))
            .max(200)
            .optional(),
        }),
      )
      .min(1)
      .max(40),
  }))();

export const setImportColumnsCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("set-import-columns"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: setImportColumnsPayload,
  }))();

export type SetImportColumnsPayload = z.infer<typeof setImportColumnsPayload>;
