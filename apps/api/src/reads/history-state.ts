import { isDeepStrictEqual } from "node:util";
import {
  canReadLedger,
  HISTORY_MONEY_STATE_KEYS,
  HISTORY_STATE_KEYS,
  type HistoryEntityType,
  type HistoryFieldChange,
  type ModuleCode,
} from "@routiq/contracts";
import { sql, type SQL } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { auditEvents } from "../db/schema.js";
import type { MoneyShown } from "./history-present.js";
import { workOrderMoneyVisibility } from "./work-order-cost.js";

/**
 * State keys that may surface as the timeline's `note` — an allowlist, never a
 * passthrough. `after_state` is a row snapshot: future user-management events
 * will put credential material in there, and nothing reaches a client from it
 * except a key named here.
 */
const NOTE_STATE_KEYS = [
  "reason",
  // Decision notes the maintenance and finance commands write (#308).
  "approvalNote",
  "rejectReason",
  "completionRejectReason",
  "cancelReason",
  "dismissReason",
  "resolutionNote",
  "sentBackReason",
  "releaseNote",
  "overrideReason",
  "rejectedReason",
  "supersedeReason",
  // The trip's close note.
  "note",
] as const;

/** A reason picked from a list (#426): a code the client words, never shown raw. */
const NOTE_CODE_STATE_KEYS = ["reasonCode"] as const;

/**
 * The first allowlisted key holding a JSON string. The `jsonb_typeof` guard
 * matters: `->>` would happily serialise an object into the note line.
 */
function firstStringSql(keys: readonly string[]): SQL<string | null> {
  const candidates = keys.map(
    (key) =>
      sql`case when jsonb_typeof(${auditEvents.afterState} -> ${key}::text) = 'string'
               then ${auditEvents.afterState} ->> ${key}::text end`,
  );
  return sql<string | null>`coalesce(${sql.join(candidates, sql`, `)}, null)`;
}

export function noteSql(): SQL<string | null> {
  return firstStringSql(NOTE_STATE_KEYS);
}

export function noteCodeSql(): SQL<string | null> {
  return firstStringSql(NOTE_CODE_STATE_KEYS);
}

/**
 * Key names that never leave this process, at any depth, whatever an allowlist
 * says. The allowlist is the gate; this is the second lock on it — a snapshot
 * that starts carrying a PIN hash under an already-allowed key (say inside
 * `crew`) is caught here rather than shipped.
 */
const CREDENTIAL_KEY_PATTERN =
  /pin|password|passphrase|secret|token|credential|hash|salt|otp|api[-_]?key|private[-_]?key/i;

const MONEY_STATE_KEYS = new Set<string>(HISTORY_MONEY_STATE_KEYS);

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Drops credential-shaped keys from nested objects; arrays keep their shape. */
function stripCredentials(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(stripCredentials);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, JsonValue>)
      .filter(([key]) => !CREDENTIAL_KEY_PATTERN.test(key))
      .map(([key, nested]) => [key, stripCredentials(nested)]),
  );
}

/**
 * A snapshot reduced to what this entity type is allowed to show. Anything the
 * allowlist does not name is gone before the row leaves the read — the response
 * is built from this, never from the raw state.
 */
function projectState(
  entityType: HistoryEntityType,
  state: unknown,
): Record<string, JsonValue> {
  if (state === null || typeof state !== "object" || Array.isArray(state)) return {};
  const snapshot = state as Record<string, JsonValue>;
  const projected: Record<string, JsonValue> = {};
  for (const key of HISTORY_STATE_KEYS[entityType]) {
    if (!Object.hasOwn(snapshot, key)) continue;
    if (CREDENTIAL_KEY_PATTERN.test(key)) continue;
    projected[key] = stripCredentials(snapshot[key] ?? null);
  }
  return projected;
}

/**
 * A vehicle's purchase price is a ledger figure (#121): the same rule as the
 * vehicle's own detail and its History tab. A work order's amounts follow the
 * work-order reads: the estimate for every role that reads work-order costs
 * (#390, #640), the rest only while FINANCE is on too (#328). Posting-line
 * totals are money too, under the same rule.
 */
export function showsHistoryMoney(
  entityType: HistoryEntityType,
  auth: AuthContext,
  modules: ReadonlySet<ModuleCode>,
): MoneyShown {
  if (entityType === "asset") return canReadLedger(auth.role) && modules.has("FINANCE");
  if (entityType === "work_order") {
    const visible = workOrderMoneyVisibility(auth, modules);
    return (field) => (field === "expectedCostMinor" ? visible.estimate : visible.actual);
  }
  return true;
}

/**
 * The fields that actually moved, in allowlist order. A missing key and a JSON
 * null read the same here: a creation event has no `before_state`, so every
 * field it recorded shows up as "was nothing, is now this".
 */
export function diffStates(
  entityType: HistoryEntityType,
  beforeState: unknown,
  afterState: unknown,
): HistoryFieldChange[] {
  const before = projectState(entityType, beforeState);
  const after = projectState(entityType, afterState);

  const changes: HistoryFieldChange[] = [];
  for (const field of HISTORY_STATE_KEYS[entityType]) {
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (isDeepStrictEqual(from, to)) continue;
    changes.push({
      field,
      kind: MONEY_STATE_KEYS.has(field) ? "MONEY" : "VALUE",
      before: from,
      after: to,
    });
  }
  return changes;
}

/** The currency the money fields in this event are denominated in. */
export function diffCurrency(
  beforeState: unknown,
  afterState: unknown,
  workspaceDefault: string,
): string {
  for (const state of [afterState, beforeState]) {
    if (state === null || typeof state !== "object") continue;
    const currency = (state as Record<string, unknown>)["currency"];
    if (typeof currency === "string" && currency.length === 3) return currency;
  }
  return workspaceDefault;
}

/**
 * What a line leaves out of its changes because the sentence, the reason or the
 * line's own time already says it, or because it is bookkeeping: link ids the
 * story itself shows, counts of child rows, template versions.
 */
const SAID_ELSEWHERE: ReadonlySet<string> = new Set([
  ...NOTE_STATE_KEYS,
  ...NOTE_CODE_STATE_KEYS,
  "status",
  "lifecycleStatus",
  "safetyCritical",
  "enabled",
  "completeness",
  "completenessCodes",
  "activityId",
  "activityNumber",
  "artifactIds",
  "assetId",
  "currency",
  "entryNumber",
  "isLatePosting",
  "issueId",
  "legIds",
  "openedByIssueId",
  "postingPeriodId",
  "readingIds",
  "resolveLinkedIssue",
  "resolvedByWorkOrderId",
  "reversedByEntryId",
  "reversesEntryId",
  "segmentIds",
  "sentBackWorkOrderId",
  "templateCode",
  "templateVersion",
  "cancelledAt",
  "closedAt",
  "commissionedAt",
  "completedAt",
  "createdAt",
  "dismissedAt",
  "endedAt",
  "lockedAt",
  "openedAt",
  "outgoingEndedAt",
  "postedAt",
  "rejectedAt",
  "releasedAt",
  "reportedAt",
  "resolvedAt",
  "sentBackAt",
  "startedAt",
  "updatedAt",
]);

/** `category.deactivated` says it; on a supplier or a person `active` is the change itself. */
const SAID_BY_ENTITY: Partial<Record<HistoryEntityType, ReadonlySet<string>>> = {
  activity: new Set(["role"]),
  category: new Set(["active"]),
};

/**
 * Facts a creation states that its reader needs next to the sentence. Every
 * other field of a new record is the record itself, one tap away.
 */
const STATED_AT_CREATION: Partial<Record<HistoryEntityType, readonly string[]>> = {
  membership: ["role", "branchScope"],
  supplier: ["supplierKind", "phone"],
  work_order: ["expectedCostMinor"],
};

const isState = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A vehicle's own fields, one change per field: the bag itself is never shown. */
function ownFieldChanges(change: HistoryFieldChange): HistoryFieldChange[] {
  const before = isState(change.before) ? change.before : {};
  const after = isState(change.after) ? change.after : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !isDeepStrictEqual(before[key] ?? null, after[key] ?? null))
    .map((key) => ({
      field: `customValues.${key}`,
      kind: "VALUE",
      before: (before[key] ?? null) as HistoryFieldChange["before"],
      after: (after[key] ?? null) as HistoryFieldChange["after"],
    }));
}

/** What a line of history shows as changed: old and new, without what it already says. */
export function lineChanges(
  entityType: HistoryEntityType,
  beforeState: unknown,
  afterState: unknown,
): HistoryFieldChange[] {
  const moved = diffStates(entityType, beforeState, afterState);
  if (!isState(beforeState)) {
    const stated = STATED_AT_CREATION[entityType] ?? [];
    return moved.filter((change) => stated.includes(change.field) && change.after !== 0);
  }
  const said = SAID_BY_ENTITY[entityType];
  const amountMoved = moved.some((change) => change.field === "amountMinor");
  return moved.flatMap((change) => {
    if (change.field === "customValues") return ownFieldChanges(change);
    if (SAID_ELSEWHERE.has(change.field) || said?.has(change.field)) return [];
    // The sentence names who took it; only a take-over has somebody else to name.
    if (change.field === "takenByPrincipalId" && (change.before === null || change.after === null)) return [];
    // That the costs are on lines says how they were typed; the expenses themselves say what they came to.
    if (change.field === "costOutcome" && change.after === "LINES") return [];
    // The lines of an entry always add up to its amount.
    if (change.field === "postings" && amountMoved) return [];
    return [change];
  });
}
