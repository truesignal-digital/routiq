import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/** Puts a draft away. Only before the first confirmation: saved records are not taken back. */
export const discardImportPayload = /* @__PURE__ */ (() => z.strictObject({ importId: z.uuid() }))();

export const discardImportCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("discard-import"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: discardImportPayload,
  }))();

export type DiscardImportPayload = z.infer<typeof discardImportPayload>;
