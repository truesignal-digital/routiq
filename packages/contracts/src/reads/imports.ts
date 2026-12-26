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

/** `FILE_SAYS`: the file calculated another amount. `RECORD_SAYS`: the record already there has something else. `COLUMN_DIFFERS`: a repeat differs in a column that is not brought over. */
export const IMPORT_NOTES = ["FILE_SAYS", "RECORD_SAYS", "COLUMN_DIFFERS", "WITHOUT_VEHICLE", "ABOVE_TANK"] as const;

/** `_OTHER`: the same record, which says something else than the row. */
export const IMPORT_BEHIND_REASONS = ["TO_FIX", "EXISTING", "EXISTING_OTHER", "REPEAT", "REPEAT_OTHER", "HIDDEN", "BY_CHOICE"] as const;

export type ImportBehindReason = (typeof IMPORT_BEHIND_REASONS)[number];

/** Why one figure of a total becomes the next: from the file's own total to the sum of its rows, then to what goes in. */
export const IMPORT_TOTAL_STEPS = ["AS_TEXT", "NOT_COUNTED", "CHANGED", "FILE_GAP", "TO_FIX", "EXISTING", "LEFT_OUT", "SAVED"] as const;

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
/** Whole francs, or litres. */
const amount = /* @__PURE__ */ (() => z.number().multipleOf(0.001))();
const totalSteps = /* @__PURE__ */ (() =>
  z.array(
    z.object({
      why: z.enum(IMPORT_TOTAL_STEPS),
      /** Signed: added to the figure above it. */
      amount,
      rows: count,
      /** The first of those rows, each with its part of the amount. */
      lines: z.array(place.extend({ amount })),
    }),
  ))();
const choice = /* @__PURE__ */ (() => z.object({ code: z.string(), labelFr: z.string().optional(), labelEn: z.string().optional() }))();

/** A row of the file, and what becomes of it. */
const row = /* @__PURE__ */ (() =>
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
    /** Out only because of an answer. Sent back to bring in this row alone, so it is about what the person was shown. */
    seen: z.string().optional(),
    /** Saving it needs someone's approval. */
    waits: z.literal(true).optional(),
    /** What the server answered when it last tried to save the row. */
    failure: z.string().optional(),
    original: z.record(z.string(), z.string()),
    values: z.record(z.string(), z.union([z.string(), z.number()])),
    /** What the person typed instead, also when it cannot be read either. Null is an emptied cell. */
    corrected: z.record(z.string(), z.string().nullable()),
    /** What the person may want to know about the row. It stops nothing. */
    notes: z.array(
      z.object({
        code: z.enum(IMPORT_NOTES),
        field: z.string().optional(),
        /** The column's own name, when it is not brought over. */
        heading: z.string().optional(),
        /** Missing when the record has none. */
        value: z.union([z.string(), z.number()]).optional(),
        /** The day the record says it. */
        day: z.string().optional(),
      }),
    ),
    issues: z.array(
      z.object({
        field: z.string().optional(),
        code: z.string(),
        suggestion: z.string().optional(),
        /** The other line, for two rows that disagree. */
        other: place.optional(),
      }),
    ),
  }))();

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
    /** Rows still to fix or to bring over since it was last confirmed. */
    left: count.optional(),
  }))();

/** `GET /v1/imports`: the last fifty, newest first. */
export const importsResponse = /* @__PURE__ */ (() => z.object({ imports: z.array(importSummary) }))();

/** `GET /v1/imports/:id`: everything the import's screens show, except its rows. */
export const importResponse = /* @__PURE__ */ (() =>
  importSummary.extend({
    /** The envelope's `expectedVersion` for the import's commands. */
    rowVersion: count,
    /** Preparing and agreeing are two rights: only Direction agrees to old money. */
    mayConfirm: z.boolean(),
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
        /** Only for a field the company's own categories make. */
        label: z.object({ labelFr: z.string(), labelEn: z.string() }).optional(),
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
        /** Rows the answer given does not cover, first in `about`: they joined since, or are compared with something new. The question is open again. */
        changed: count.optional(),
        /** Sent back with the answer, so it is about what the person was shown. */
        seen: z.string().optional(),
        heading: z.string().optional(),
        /** The first rows it is about, in the file's own words, when it is about a few. */
        about: z.array(place.extend({ cells: z.array(z.object({ field: z.string(), text: z.string() })) })).optional(),
        answer: z.string().optional(),
      }),
    ),
    counts,
    blankLines: count,
    /** Totals, notes and repeated headings: lines of the file that are nobody's record. */
    otherLines: count,
    /** Ready rows that say something else than a record already there: they go in, and the person knows it before agreeing. */
    differing: count,
    totals: z.array(
      z.object({
        field: z.string(),
        ready: amount,
        saved: amount,
        /** Each sheet walked from its own TOTAL row down to what goes in. */
        sheets: z.array(
          z.object({
            sheet: count,
            /** The file's own TOTAL row. A check, never a record. */
            printed: amount.optional(),
            /** From `printed` to `file`. Empty when the sheet has no total. */
            toFile: totalSteps,
            /** Every record row, whatever becomes of it. */
            file: amount,
            toReady: totalSteps,
            ready: amount,
          }),
        ),
        /** Rows without an amount we can read. */
        unknown: namedRows,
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
    /** The ready rows counted by what they become, such as the branch and the vehicle type. A row that becomes several records counts once for each. */
    groups: z.array(z.object({ values: z.record(z.string(), z.string()), rows: count })),
    /** The rows that stay out, by why. */
    behind: z.array(namedRows.extend({ why: z.enum(IMPORT_BEHIND_REASONS) })),
    /** The ready rows to hold against the file before agreeing, some of every sheet. */
    compared: z.array(row),
    /** Counted from the records themselves after a run, beside the numbers agreed to. */
    result: z
      .object({
        records: count,
        agreedRecords: count,
        /** Of the saved records, those still waiting for someone's approval. */
        waiting: count.optional(),
        totals: z.record(z.string(), amount),
        agreedTotals: z.record(z.string(), amount),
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
    rows: z.array(row),
    nextCursor: z.string().optional(),
  }))();

export type ImportKindsResponse = z.infer<typeof importKindsResponse>;
export type ImportsResponse = z.infer<typeof importsResponse>;
export type ImportSummary = ImportsResponse["imports"][number];
export type ImportResponse = z.infer<typeof importResponse>;
export type ImportRowsResponse = z.infer<typeof importRowsResponse>;
export type ImportPlace = z.infer<typeof place>;
export type ImportRow = ImportRowsResponse["rows"][number];
