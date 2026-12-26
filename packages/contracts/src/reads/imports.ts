import { z } from "zod";
import { IMPORT_KIND_CODES } from "../commands/start-import.js";
import { MODULE_CODES } from "../modules.js";

/** What a row of the file is today. Worked out on every read, never stored. */
export const IMPORT_ROW_STATES = ["READY", "TO_FIX", "EXISTING", "LEFT_OUT", "SAVED"] as const;

export type ImportRowState = (typeof IMPORT_ROW_STATES)[number];

export const IMPORT_LEFT_OUT_REASONS = [
  "TOTAL",
  "NOTE",
  "HEADER_AGAIN",
  "EMPTY",
  "REPEAT",
  "HIDDEN",
  "BY_CHOICE",
] as const;

/** `STOPPED` needs a person; `RUNNING` carries on by itself, also after a restart. */
export const IMPORT_RUN_STATES = ["RUNNING", "FINISHED", "STOPPED"] as const;

const count = /* @__PURE__ */ (() => z.number().int().nonnegative())();
/** One line of the file. Its number is only unique inside its sheet. */
const place = /* @__PURE__ */ (() => z.object({ sheet: count, line: z.number().int().positive() }))();
const namedRows = /* @__PURE__ */ (() => z.object({ rows: count, lines: z.array(place) }))();
const counts = /* @__PURE__ */ (() =>
  z.object({
    total: count,
    ready: count,
    /** Of the ready rows, those that will wait for someone's approval. */
    waiting: count,
    toFix: count,
    existing: count,
    leftOut: count,
    saved: count,
  }))();
const choice = /* @__PURE__ */ (() => z.object({ code: z.string(), labelFr: z.string().optional(), labelEn: z.string().optional() }))();

/** `GET /v1/import-kinds`: what this member can bring, and why not. */
export const importKindsResponse = /* @__PURE__ */ (() =>
  z.object({
    kinds: z.array(
      z.object({
        code: z.enum(IMPORT_KIND_CODES),
        module: z.enum(MODULE_CODES),
        /** False while the module is switched off for the company. */
        moduleOn: z.boolean(),
      }),
    ),
  }))();

const run = /* @__PURE__ */ (() =>
  z.object({
    state: z.enum(IMPORT_RUN_STATES),
    /** Of the rows agreed to so far: saved, refused by the server, and all of them. */
    done: count,
    refused: count,
    total: count,
    /** Why it stopped. */
    code: z.string().optional(),
  }))();

const importSummary = /* @__PURE__ */ (() =>
  z.object({
    id: z.uuid(),
    kind: z.enum(IMPORT_KIND_CODES),
    fileName: z.string(),
    /** An import put away is in no list and answers 404. */
    status: z.enum(["DRAFT", "CONFIRMED"]),
    preparedBy: z.string(),
    createdAt: z.string(),
    confirmedAt: z.string().optional(),
    run: run.optional(),
  }))();

/** `GET /v1/imports`: the last fifty, newest first. */
export const importsResponse = /* @__PURE__ */ (() => z.object({ imports: z.array(importSummary) }))();

/** `GET /v1/imports/:id`: everything the import's screens show, except its rows. */
export const importResponse = /* @__PURE__ */ (() =>
  importSummary.extend({
    /** The envelope's `expectedVersion` for the import's commands. */
    rowVersion: count,
    sheets: z.array(
      z.object({
        position: count,
        name: z.string(),
        hidden: z.boolean(),
        included: z.boolean(),
        headerLine: z.number().int().positive().nullable(),
        rows: count,
        columns: z.array(
          z.object({
            index: count,
            heading: z.string(),
            field: z.string().nullable(),
            /** False until the person agrees to the match, or to having none. */
            sure: z.boolean(),
            /** Pay or a PIN: this column was never read. */
            withheld: z.literal(true).optional(),
            examples: z.array(z.string()),
          }),
        ),
        /** The first lines as the file has them, to point at the headings. */
        firstLines: z.array(z.object({ line: z.number().int().positive(), cells: z.array(z.string()) })),
      }),
    ),
    fields: z.array(
      z.object({
        code: z.string(),
        type: z.enum(["text", "amount", "whole", "year", "distance", "decimal", "date", "choice"]),
        required: z.literal(true).optional(),
        /** Worked out from the other fields, so it cannot be typed. */
        derived: z.literal(true).optional(),
        choices: z.array(choice).optional(),
      }),
    ),
    questions: z.array(
      z.object({
        code: z.string(),
        type: z.enum(["choice", "date"]),
        options: z.array(choice).optional(),
        /** Read in the file. Offered, never applied without an answer. */
        suggestion: z.string().optional(),
        rows: count,
        heading: z.string().optional(),
        /** The first rows it is about, in the file's own words, when it is about a few. */
        about: z.array(place.extend({ words: z.string() })).optional(),
        answer: z.string().optional(),
      }),
    ),
    counts,
    blankLines: count,
    /** Totals, notes and repeated headings: lines of the file that are nobody's record. */
    otherLines: count,
    totals: z.array(
      z.object({
        field: z.string(),
        file: z.number().int(),
        ready: z.number().int(),
        toFix: z.number().int(),
        existing: z.number().int(),
        leftOut: z.number().int(),
        saved: z.number().int(),
        /** The file's own TOTAL row. A check, never a record. */
        printed: z.number().int().optional(),
        /** The rows whose amounts stay out, by what became of them. */
        outside: z.object({ toFix: namedRows, existing: namedRows, leftOut: namedRows }),
        /** Amounts typed as text, which Excel does not add. Only set when they are the whole gap between `printed` and `file`. */
        asText: count.optional(),
        unknown: count,
      }),
    ),
    /** The same words with the same problem, once, so one answer can settle all their rows. */
    problems: z.array(
      z.object({
        field: z.string(),
        code: z.string(),
        /** What the cells say. Empty for empty cells. */
        words: z.string(),
        suggestion: z.string().optional(),
        rows: count,
        /** The first few, to find them in the file. */
        lines: z.array(place),
      }),
    ),
    /** The ready rows counted by what they become, such as the branch and the vehicle type. */
    groups: z.array(z.object({ values: z.record(z.string(), z.string()), rows: count })),
    /** Counted from the records themselves after a run, beside the numbers agreed to. */
    result: z
      .object({
        records: count,
        agreedRecords: count,
        totals: z.record(z.string(), z.number().int()),
        agreedTotals: z.record(z.string(), z.number().int()),
      })
      .optional(),
  }))();

export const importRowsQuery = /* @__PURE__ */ (() =>
  z.object({
    state: z.enum(IMPORT_ROW_STATES).optional(),
    cursor: z.string().regex(/^\d+\.\d+$/).optional(),
  }))();

/** `GET /v1/imports/:id/rows`: fifty rows in file order. */
export const importRowsResponse = /* @__PURE__ */ (() =>
  z.object({
    rows: z.array(
      z.object({
        id: z.uuid(),
        sheet: count,
        line: z.number().int().positive(),
        hidden: z.boolean(),
        state: z.enum(IMPORT_ROW_STATES),
        reason: z.enum(IMPORT_LEFT_OUT_REASONS).optional(),
        repeats: place.optional(),
        /** The record it made, or the one already there. */
        recordId: z.uuid().optional(),
        /** Saving it needs someone's approval. */
        waits: z.literal(true).optional(),
        /** What the server answered when it last tried to save the row. */
        failure: z.string().optional(),
        original: z.record(z.string(), z.string()),
        values: z.record(z.string(), z.union([z.string(), z.number()])),
        /** What the person typed instead, also when it cannot be read either. Null is an emptied cell. */
        corrected: z.record(z.string(), z.string().nullable()),
        issues: z.array(
          z.object({
            field: z.string().optional(),
            code: z.string(),
            suggestion: z.string().optional(),
            /** The other line, for two rows that disagree. */
            other: place.optional(),
          }),
        ),
      }),
    ),
    nextCursor: z.string().optional(),
  }))();

export type ImportKindsResponse = z.infer<typeof importKindsResponse>;
export type ImportsResponse = z.infer<typeof importsResponse>;
export type ImportSummary = ImportsResponse["imports"][number];
export type ImportResponse = z.infer<typeof importResponse>;
export type ImportRowsResponse = z.infer<typeof importRowsResponse>;
export type ImportPlace = z.infer<typeof place>;
export type ImportRow = ImportRowsResponse["rows"][number];
