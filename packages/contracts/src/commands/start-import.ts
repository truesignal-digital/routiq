import { z } from "zod";
import { commandEnvelope } from "../envelope.js";

/** Kinds of record a company can bring (ADR-0021), in the order the screen offers them. */
export const IMPORT_KIND_CODES = ["VEHICLES", "READINGS", "DOCUMENTS", "PEOPLE", "SUPPLIERS", "STOCK", "EXPENSES", "FUEL"] as const;

export type ImportKindCode = (typeof IMPORT_KIND_CODES)[number];

/**
 * Reads an uploaded file into a draft import. Nothing the file holds becomes a
 * record until `confirm-import`. The envelope links the same file in
 * `sourceArtifactIds`.
 */
export const startImportPayload = /* @__PURE__ */ (() =>
  z.strictObject({
    importId: z.uuid(),
    artifactId: z.uuid(),
    kind: z.enum(IMPORT_KIND_CODES),
  }))();

export const startImportCommand = /* @__PURE__ */ (() =>
  z.strictObject({
    name: z.literal("start-import"),
    version: z.literal(1),
    envelope: commandEnvelope,
    payload: startImportPayload,
  }))();

export type StartImportPayload = z.infer<typeof startImportPayload>;
