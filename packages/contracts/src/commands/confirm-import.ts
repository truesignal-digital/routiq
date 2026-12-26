import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

const count = /* @__PURE__ */ (() => z.number().int().nonnegative())();

/**
 * Starts saving the rows that are ready. `seen` is what the person read on the
 * check screen: when the company's records changed since, the numbers differ
 * and the command answers IMPORT_CHANGED instead of saving something else.
 */
export const confirmImportPayload = /* @__PURE__ */ (() =>
  z.strictObject({
    importId: z.uuid(),
    seen: z.strictObject({
      ready: count,
      waiting: count,
      toFix: count,
      existing: count,
      leftOut: count,
    }),
  }))();

export const confirmImportCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("confirm-import"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: confirmImportPayload,
  }))();

export type ConfirmImportPayload = z.infer<typeof confirmImportPayload>;
