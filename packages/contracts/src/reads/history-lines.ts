import { z } from "zod";
import { COMMAND_ORIGINS, moneyMinor } from "../envelope.js";
import {
  historyActor,
  historyCommandRef,
  historyEntityType,
  historyWhoAndWhen,
  vehicleHistoryKind,
} from "./history.js";
import { recordArtifact } from "./artifacts.js";
import { historyDiffChange } from "./history-fields.js";
import { listQuery, listResponse } from "./list.js";

/** A story is known by the record it started from: `operational_issue:<id>`. */
export const historyStoryId = z.string().regex(/^[a-z_]+:[0-9a-f-]{36}$/);

/**
 * The facts a line may carry, per subject — an allowlist, never a passthrough
 * of the audit snapshots. `asset.assigned` resolves the ids it moved into
 * names through same-workspace joins.
 */
export const VEHICLE_HISTORY_PARAMS = {
  activity: ["activityNumber", "customerName", "originName", "destinationName"],
  movement_leg: ["originName", "destinationName", "distanceKm"],
  meter_reading: ["readingType", "value", "source"],
  document: ["documentTypeLabelFr", "documentTypeLabelEn", "documentNumber", "expiresAt"],
  financial_entry: [
    "entryNumber",
    "direction",
    "categoryLabelFr",
    "categoryLabelEn",
    "status",
    "artifactCount",
  ],
  operational_issue: ["recordNumber", "description", "safetyCritical"],
  work_order: ["recordNumber", "description"],
  asset_availability_interval: ["issueDescription"],
  "asset.assigned": [
    "custodianDisplayName",
    "previousCustodianDisplayName",
    "branchCode",
    "previousBranchCode",
  ],
  note: ["body"],
  stock_movement: ["itemName", "quantity", "unit", "branchName"],
} as const;

export const historyParams = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

/** One thing somebody did: who, what, when, and what it changed. */
export const historyLine = z.object({
  eventId: z.uuid(),
  /** Open vocabulary (`HISTORY_EVENT_TYPES` names today's): an older client meets newer events. */
  eventType: z.string(),
  /** Null for a record that is no part of a vehicle's history, such as a supplier. */
  kind: vehicleHistoryKind.nullable(),
  occurredAt: z.iso.datetime(),
  actor: historyActor,
  origin: z.enum(COMMAND_ORIGINS),
  subject: z.object({
    entityType: historyEntityType,
    id: z.uuid(),
    /** Entry, trip, document or stock movement number; null where the record has none. */
    number: z.string().nullable(),
  }),
  /**
   * Money (MONEY, and STOCK for the roles that may see its value): the SIGNED
   * share of this vehicle or record — a cancellation is negative.
   */
  amountMinor: z.number().int().nullable(),
  /** Of `amountMinor` and of the money in `changes`; null when the line shows no money. */
  currency: z.string().length(3).nullable(),
  /** Keys from VEHICLE_HISTORY_PARAMS for the subject; `status` is the entry's current one. */
  params: historyParams,
  /**
   * Reopen motifs and correction reasons, lifted server-side from an allowlist
   * of state keys; null when the event carries none.
   */
  note: z.string().nullable(),
  /**
   * A reason picked from a list (`reasonCode`, #426), for the client to put in
   * words; the free text, when there is any, stays in `note`.
   */
  noteCode: z.string().nullable(),
  /**
   * What the event changed, minus what its sentence or its reason already
   * says. A field with no `before` is a fact the event stated, not a change.
   */
  changes: z.array(historyDiffChange),
  /**
   * The pictures and scans sent with the event. Each opens through
   * `/v1/history/:entityType/:entityId/:eventId/artifacts/:artifactId/download-url`.
   */
  files: z.array(recordArtifact),
});

/** A line of one record's history, with the receipt of the call that wrote it. */
export const historyItem = historyLine.extend({
  command: historyCommandRef,
  /** Every column the write touched, as the audit row recorded it. */
  changedFields: z.array(z.string()),
  /** The fields `GET /v1/history/:entityType/:entityId/:eventId` would list, in its order (#465). */
  shownFields: z.array(z.string()),
});

/** Who appears in a history, for its person filter. On the first page only. */
export const historyPerson = z.object({ principalId: z.uuid(), displayName: z.string() });

export const historyListResponse = listResponse(historyItem).extend({
  people: z.array(historyPerson),
});

/** Newest first, fixed server-side. `kind` repeats for several kinds. */
const kindFilter = z
  .union([vehicleHistoryKind, z.array(vehicleHistoryKind).min(1)])
  .optional()
  .transform((value) => (value === undefined ? undefined : Array.isArray(value) ? value : [value]));

export const vehicleHistoryQuery = listQuery({
  kind: kindFilter,
  ...historyWhoAndWhen,
  /** One story's lines: every line of it the caller may read. */
  story: historyStoryId.optional(),
});

export const vehicleHistoryItem = historyLine.extend({ kind: vehicleHistoryKind });
export const vehicleHistoryResponse = listResponse(vehicleHistoryItem);

/** Where a story stands now. Null where the record has no such state (a reading, a document). */
export const HISTORY_STORY_STATES = [
  "REPORTED",
  "SENT_BACK",
  "TAKEN",
  "WAITS_APPROVAL",
  "BEING_REPAIRED",
  "REPAIRED",
  "BACK_ON_ROAD",
  "REFUSED",
  "CANCELLED",
  "DISMISSED",
  "PLANNED",
  "UNDER_WAY",
  "CLOSED",
] as const;
export const historyStoryState = z.enum(HISTORY_STORY_STATES);

export const vehicleStoriesQuery = listQuery({ kind: kindFilter, ...historyWhoAndWhen });

/**
 * One thing that happened, start to finish: a problem with its repair, parts,
 * cost and return to the road; a trip with its legs and expenses; or a single
 * event that belongs to nothing else. Counts and sums cover the lines the
 * caller may read, and only those. A filter picks the stories holding a line
 * that matches; the story still tells all of itself.
 */
export const vehicleStory = z.object({
  id: historyStoryId,
  /** The record the story started from; its `params` name the story. */
  root: z.object({ entityType: z.string(), id: z.uuid() }),
  kind: vehicleHistoryKind,
  params: historyParams,
  state: historyStoryState.nullable(),
  /** The vehicle is off the road for this story right now. */
  offRoad: z.boolean(),
  firstAt: z.iso.datetime(),
  /** The newest line: when and by whom the story last moved. */
  last: vehicleHistoryItem,
  lineCount: z.number().int().positive(),
  /** Posted, net of cancellations; null when the caller may see none in it. */
  spentMinor: moneyMinor.nullable(),
  earnedMinor: moneyMinor.nullable(),
  /** Still to approve, and in neither sum above; null when nothing the caller may see waits. */
  spentToApproveMinor: moneyMinor.nullable(),
  earnedToApproveMinor: moneyMinor.nullable(),
  currency: z.string().length(3).nullable(),
});

export const vehicleStoriesResponse = listResponse(vehicleStory).extend({
  people: z.array(historyPerson),
});

export type HistoryParams = z.infer<typeof historyParams>;
export type HistoryLine = z.infer<typeof historyLine>;
export type HistoryItem = z.infer<typeof historyItem>;
export type HistoryPerson = z.infer<typeof historyPerson>;
export type HistoryListResponse = z.infer<typeof historyListResponse>;
export type VehicleHistoryQuery = z.infer<typeof vehicleHistoryQuery>;
export type VehicleHistoryItem = z.infer<typeof vehicleHistoryItem>;
export type VehicleHistoryResponse = z.infer<typeof vehicleHistoryResponse>;
export type HistoryStoryState = z.infer<typeof historyStoryState>;
export type VehicleStory = z.infer<typeof vehicleStory>;
export type VehicleStoriesQuery = z.infer<typeof vehicleStoriesQuery>;
export type VehicleStoriesResponse = z.infer<typeof vehicleStoriesResponse>;
