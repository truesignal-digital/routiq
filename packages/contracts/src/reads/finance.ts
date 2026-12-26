import { z } from "zod";
import { PROFITABILITY_LAYERS } from "../commands/categories.js";
import { periodCode } from "../commands/lock-period.js";
import { cancellationReasonCode } from "../commands/reverse-entry.js";
import { entryApprover } from "./approval-chain.js";
import { historyActor } from "./history.js";
import { listResponse } from "./list.js";
import { settlementState } from "./owed.js";

const categoryType = z.object({
  code: z.string(),
  labelFr: z.string(),
  labelEn: z.string(),
});

/** An entry's category, with the profitability layer it rolls up into (§4.2). */
const entryCategory = categoryType.extend({
  layer: z.enum(PROFITABILITY_LAYERS).nullable(),
});

/**
 * An entry's paperwork in five honest states — none of them "verified" (see
 * `entryEvidenceState` in @routiq/domain for the rule and its precedence).
 */
export const ENTRY_EVIDENCE_STATES = [
  "SUPPLIED",
  "PAYMENT_REFERENCE",
  "NOT_EXPECTED",
  "IMPORTED",
  "NOT_SUPPLIED",
] as const;
export const entryEvidenceState = z.enum(ENTRY_EVIDENCE_STATES);

/**
 * `artifactCount` counts distinct files linked to the entry: those of the
 * command that recorded it plus every `attach-evidence`. A reversal row is
 * computed like any other; it never needs paperwork of its own, so clients
 * ignore it where `reversesEntryId` is set, and `evidence=MISSING` skips it.
 * Known imprecision: a file attached to a composite sheet counts for every
 * entry that sheet created.
 */
export const entryEvidence = z.object({
  state: entryEvidenceState,
  artifactCount: z.number().int().nonnegative(),
});

/** `YYYY-MM`, a calendar month. */
export const monthCode = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** Both the original and negative reversal contribute to signed ledger totals. */
export const ledgerEntryStatuses = ["POSTED", "REVERSED"] as const;

/** LEDGER is a read-filter bucket, never a stored entry status. */
export const financialEntryFilters = z.object({
  status: z.enum(["SUBMITTED", "POSTED", "REJECTED", "REVERSED", "LEDGER"]).optional(),
  direction: z.enum(["EXPENSE", "REVENUE"]).optional(),
  periodCode: z.string().optional(),
  /** Month of the ECONOMIC date — the basis for pending and rejected money. */
  economicMonth: monthCode.optional(),
  /**
   * A window of ECONOMIC dates, both inclusive, either end alone allowed: how a
   * figure over any range opens exactly the entries it counts (#829).
   */
  economicFrom: z.iso.date().optional(),
  economicTo: z.iso.date().optional(),
  /** Entries still waiting for paperwork: NOT_SUPPLIED, reversals excluded. */
  evidence: z.enum(["MISSING"]).optional(),
  assetId: z.uuid().optional(),
  /**
   * `NONE`: entries with no line on any vehicle. Every filter narrows the
   * others, so together with `assetId` it lists nothing.
   */
  vehicle: z.enum(["NONE"]).optional(),
  /**
   * Part of what a person remembers of an entry: what it was for (its words or
   * its category, in either language), who was paid, or its number.
   */
  search: z.string().trim().max(160).optional(),
  branchId: z.uuid().optional(),
  /**
   * Expenses paid to one supplier (ADR-0016), or `NONE`: entries that name no
   * supplier by id, typed text or blank. How a supplier-spend row opens its
   * entries.
   */
  supplier: z.union([z.uuid(), z.literal("NONE")]).optional(),
  /** A category's code: how a reason on the Dashboard opens the entries behind it. */
  category: z.string().min(1).max(64).optional(),
  /** `ME`: only what the caller recorded, for the first page of someone who captures. */
  recordedBy: z.enum(["ME"]).optional(),
  /**
   * `OPEN`: entries refused in the last 14 days whose maker has not recorded
   * the same amount again since. What someone who records still has to answer.
   */
  refused: z.enum(["OPEN"]).optional(),
  /**
   * `events` (default): one line per real event (#427). A cancellation whose
   * original falls in the same filtered window is left out and named on the
   * original instead. `books`: every signed row, originals and cancellations.
   */
  view: z.enum(["events", "books"]).optional(),
});

/**
 * `GET /v1/finance/entries/export` (#429): the list's filters, without the
 * view (the file holds both), and the language its headers are written in.
 */
export const financialEntryExportQuery = financialEntryFilters.omit({ view: true }).extend({
  lang: z.enum(["fr", "en"]).optional(),
});
export type FinancialEntryExportQuery = z.infer<typeof financialEntryExportQuery>;

/** Above this many rows the export refuses with EXPORT_TOO_LARGE: narrow the filters. */
export const ENTRY_EXPORT_ROW_LIMIT = 50_000;

/** The cancellation of an original entry, as its line in a money list names it (#427). */
export const entryCancellation = z.object({
  entryId: z.uuid(),
  entryNumber: z.string(),
  postingPeriodCode: z.string().nullable(),
  postedAt: z.iso.datetime().nullable(),
  /** Null for a cancellation recorded before reasons were picked from a list. */
  reasonCode: z.string().nullable(),
  reasonText: z.string().nullable(),
  recordedBy: historyActor,
  /**
   * The cancellation is not a line of this list: it falls in the same window
   * as the original, which then counts 0 there. False in the books view and
   * when the cancellation posted in a later month than the list shows.
   */
  folded: z.boolean(),
});

/** On a cancellation's own line: the original it cancels, and that original's month. */
export const cancelledEntryRef = z.object({
  entryId: z.uuid(),
  entryNumber: z.string(),
  postingPeriodCode: z.string().nullable(),
});

export const financialEntryListItem = z.object({
  id: z.uuid(),
  entryNumber: z.string(),
  direction: z.enum(["REVENUE", "EXPENSE"]),
  status: z.enum(["SUBMITTED", "POSTED", "REJECTED", "REVERSED"]),
  category: entryCategory,
  amountMinor: z.number(),
  currency: z.string(),
  economicDate: z.iso.date(),
  postingPeriodCode: z.string().nullable(),
  isLatePosting: z.boolean(),
  branchId: z.uuid(),
  /** What the money was for, as the person wrote it. */
  description: z.string().nullable(),
  /** Every vehicle the entry names, by code. */
  assetCodes: z.array(z.string()),
  /** The same vehicles with their plates, null when nobody recorded one. */
  vehicles: z.array(z.object({ assetCode: z.string(), registrationNumber: z.string().nullable() })),
  counterpartyName: z.string().nullable(),
  /** The supplier the entry was paid to, when picked from the list (ADR-0016). */
  supplierId: z.uuid().nullable(),
  /** ON_ACCOUNT: the company had paid nothing when the cost was recorded (ADR-0019). */
  paymentMethod: z.enum(["CASH", "MOMO", "OM", "BANK", "OTHER", "ON_ACCOUNT"]),
  estimateStatus: z.enum(["ACTUAL", "ESTIMATED"]),
  postedAt: z.iso.datetime().nullable(),
  rowVersion: z.number(),
  /** Set on a reversal row: the entry it cancels. */
  reversesEntryId: z.uuid().nullable(),
  /** On an original: its posted cancellation, when the reader may read it (#427). */
  cancelledBy: entryCancellation.nullable(),
  /** On a cancellation's line: the original, when the reader may read it. */
  cancels: cancelledEntryRef.nullable(),
  /** Who recorded the entry, masked for PLATFORM actors like the history read. */
  recordedBy: historyActor,
  evidence: entryEvidence,
  /**
   * With an `assetId` filter: the SIGNED sum of this entry's lines on that
   * vehicle — a split entry contributes only its share. Null without the filter.
   */
  assetShareMinor: z.number().int().nullable(),
  /**
   * With an `assetId` filter: what the vehicle's lines are attributed to, from
   * its first line carrying each dimension. Null without the filter.
   */
  assetLinks: z
    .object({
      activityId: z.uuid().nullable(),
      activityNumber: z.string().nullable(),
      workOrderId: z.uuid().nullable(),
      /** The work order's number (#608); the client words the prefix. */
      workOrderNumber: z.number().int().positive().nullable(),
    })
    .nullable(),
  /**
   * The trip and the work order the entry belongs to, from its first line
   * carrying each, on any vehicle (#87). Set with or without a filter. The
   * work order opens in its vehicle's workspace, so its asset comes along.
   */
  links: z.object({
    activityId: z.uuid().nullable(),
    activityNumber: z.string().nullable(),
    workOrderId: z.uuid().nullable(),
    workOrderAssetId: z.uuid().nullable(),
    /** The work order's number (#608); the client words the prefix. */
    workOrderNumber: z.number().int().positive().nullable(),
    /** The work order's description, its title on the vehicle's Maintenance tab (#547). */
    workOrderDescription: z.string().nullable(),
  }),
  /**
   * On an allocation entry only (docs/specs/stock.md, #758): the stock
   * movement that moved a part's cost from the store to the vehicle, with the
   * part and the quantity, so the vehicle's Money says "Pièces du magasin ·
   * Filtre à huile × 2". Absent on every ordinary entry. Allocation entries
   * are listed only with an `assetId` filter: the vehicle's Money.
   */
  stockMovement: z
    .object({
      id: z.uuid(),
      kind: z.enum(["ISSUE", "RETURN"]),
      itemName: z.string(),
      /** Whole units of the part, always positive: the kind says which way. */
      quantity: z.number().int().positive(),
    })
    .optional(),
});

/** `entries`, not `items`: the published key on /v1/finance/entries (ADR-0003). */
export const financialEntryListResponse = listResponse(financialEntryListItem, {
  key: "entries",
});

const financialPosting = z.object({
  lineNo: z.number(),
  amountMinor: z.number(),
  assetId: z.uuid().nullable(),
  assetCode: z.string().nullable(),
  assetAttribution: z.enum(["DIRECT", "ALLOCATED"]),
  /** The trip and work order the line is attributed to, so an edit keeps them. */
  activityId: z.uuid().nullable(),
  workOrderId: z.uuid().nullable(),
  category: categoryType,
});

/**
 * One file behind an entry. `via` says how it got there: with the command that
 * recorded the entry, or through a later `attach-evidence`. Downloads go
 * through the entry-scoped route, never the workspace-wide one.
 */
export const entryEvidenceFile = z.object({
  artifactId: z.uuid(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  originalFileName: z.string().nullable(),
  sha256: z.string(),
  attachedAt: z.iso.datetime(),
  attachedBy: historyActor,
  via: z.enum(["RECORDED", "ATTACHED"]),
});

/** The one-line-per-event fields belong to money lists, not to a single entry. */
const entryRecord = financialEntryListItem.omit({ cancelledBy: true, cancels: true });

export const financialEntryDetail = entryRecord.extend({
  paymentReference: z.string().nullable(),
  sourceReference: z.string().nullable(),
  rejectedReason: z.string().nullable(),
  reversedByEntryId: z.uuid().nullable(),
  /**
   * Why the entry was cancelled (#426): on a cancellation, its own reason; on
   * the entry it cancelled, the same one. Null on an entry never cancelled.
   */
  cancellation: z
    .object({ reasonCode: cancellationReasonCode, reasonText: z.string().nullable() })
    .nullable(),
  postings: z.array(financialPosting),
  /** The files counted by `evidence.artifactCount`, oldest first. */
  evidenceFiles: z.array(entryEvidenceFile),
  /**
   * For the viewer: the approval chain keeps their role from deciding this
   * pending entry, so Direction decides it (ADR-0009: Finance up to its band,
   * 1 000 000 XAF by default). False when the entry is not pending, when the viewer may
   * decide it, and for roles outside the entry chain.
   */
  directionDecides: z.boolean().default(false),
  /** Who decides it while it waits, the same for every viewer (#542); null once it no longer waits. */
  approver: entryApprover.nullable().default(null),
  /** Who approved it, and when. Null while it waits, and for an entry that posted on recording. */
  approval: z.object({ by: historyActor, at: z.iso.datetime() }).nullable().default(null),
  /**
   * Who refused it, and when. `recordedAgain` is the first entry its maker
   * recorded after that for the same amount and direction, when the reader may
   * read it: so nobody records the same money twice.
   */
  rejection: z
    .object({
      by: historyActor,
      at: z.iso.datetime(),
      recordedAgain: z.object({ entryId: z.uuid(), entryNumber: z.string() }).nullable(),
    })
    .nullable()
    .default(null),
  /**
   * A line names a COMPLETED work order, so a cost recorded on it now, again
   * or by an edit, is a late invoice (#82): it waits for review whatever its
   * amount and needs a reason (LATE_COST_REASON_REQUIRED). Lets the form ask
   * for the reason up front (#613). Absent reads as false.
   */
  lateWorkOrderCost: z.boolean().optional(),
  /**
   * Who paid, what was paid since and what is left (ADR-0019). Null when nobody
   * was asked: an expense from before the question, which is neither "paid" nor
   * "owed". Absent from an older server, which reads the same.
   */
  settlement: settlementState.nullable().optional(),
  /** Litres of a fuel expense, to one decimal (#766); null when nobody recorded them. */
  litres: z.number().positive().nullable().default(null),
  /**
   * What the tank of the one vehicle on this fuel expense holds, when the
   * litres recorded are more than that (#766); null otherwise. Compared with
   * the tank size as it is now, so correcting the vehicle clears it.
   */
  litresAboveTank: z.number().int().positive().nullable().default(null),
});

export type EntryEvidenceState = z.infer<typeof entryEvidenceState>;
export type EntryEvidence = z.infer<typeof entryEvidence>;
export type EntryEvidenceFile = z.infer<typeof entryEvidenceFile>;
export type EntryCancellation = z.infer<typeof entryCancellation>;
export type CancelledEntryRef = z.infer<typeof cancelledEntryRef>;
export type FinancialEntryListItem = z.infer<typeof financialEntryListItem>;
export type FinancialEntryListResponse = z.infer<typeof financialEntryListResponse>;
export type FinancialPosting = z.infer<typeof financialPosting>;
export type FinancialEntryDetail = z.infer<typeof financialEntryDetail>;

export const pendingApprovalItem = entryRecord.extend({
  submittedByPrincipalId: z.uuid(),
  submittedAt: z.iso.datetime(),
  /**
   * For the viewer: the approval chain keeps their role from deciding this
   * pending entry, so Direction decides it (ADR-0009: Finance up to its band,
   * 1 000 000 XAF by default). False when the entry is not pending, when the viewer may
   * decide it, and for roles outside the entry chain.
   */
  directionDecides: z.boolean().default(false),
});

/**
 * Keyset-paginated like every list read, but it also publishes `total`: the
 * dashboard card and the queue badge count the whole queue, not the page. The
 * `entries` key is inherited from before ADR-0003, same as the entries list.
 */
export const pendingApprovalsResponse = listResponse(pendingApprovalItem, {
  key: "entries",
}).extend({
  total: z.number(),
  /**
   * Pending entries the `branchId` filter excludes, inside the caller's branch
   * scope — zero when the queue already spans every branch. A decision queue
   * may narrow, but never silently: this is what the narrowing is hiding.
   */
  outsideBranchCount: z.number().int().nonnegative().default(0),
});

export const periodRead = z.object({
  periodCode: z.string(),
  status: z.enum(["OPEN", "LOCKED"]),
  lockedAt: z.iso.datetime().nullable(),
  /** The rows of the month's list: one for an entry cancelled in the same month. */
  entryCount: z.number(),
  /**
   * What the month still needs before it is closed: its entries to approve and
   * its receipts to add. An older server sends neither, which is not a zero.
   */
  waitingCount: z.number().int().nonnegative().optional(),
  receiptsMissingCount: z.number().int().nonnegative().optional(),
  rowVersion: z.number(),
});

export const periodsResponse = z.object({
  periods: z.array(periodRead),
  /**
   * The month it is now in the workspace's time zone, the one late postings
   * fall into. Clients use it instead of the device clock (#591).
   */
  currentPeriodCode: periodCode,
});

/** One closing or reopening of a month: who, when, and the reason a reopening gives. */
export const periodEvent = z.object({
  id: z.uuid(),
  kind: z.enum(["CLOSED", "REOPENED"]),
  occurredAt: z.iso.datetime(),
  actor: historyActor,
  reason: z.string().nullable(),
});

/**
 * `GET /v1/finance/periods/:periodCode` (#890): one month opened. The money is
 * by the month an entry was posted in, so a closed month never moves; `late`
 * names the entries dated in one month and posted in another, which is where
 * Money, by date, can differ. Money and the rows behind it stay inside the
 * reader's branches; what blocks closing is the whole company's, as in the list.
 */
export const periodDetailResponse = periodRead.extend({
  /** The month it is now: a month that is over can be closed. */
  currentPeriodCode: periodCode,
  currency: z.string(),
  revenueMinor: z.number().int(),
  expenseMinor: z.number().int(),
  profitMinor: z.number().int(),
  /** Expenses only, largest first. They add up to `expenseMinor`. */
  categories: z.array(
    categoryType.extend({
      expenseMinor: z.number().int(),
      /**
       * Why a category is below zero: it takes back entries posted in another
       * month, by the month they are dated in. Empty when that is not the
       * reason. `entryId` is the cancellation, or null when there are several.
       */
      cancels: z.array(z.object({ datedMonth: periodCode, entryId: z.uuid().nullable() })),
    }),
  ),
  /** The rows the reader's list of the month shows: one for an entry cancelled in the same month. */
  readableEntryCount: z.number().int().nonnegative(),
  /** Those in another currency, so in no total. */
  otherCurrencyEntries: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative(),
  receiptsMissingCount: z.number().int().nonnegative(),
  /** Of those two, the ones in branches the reader cannot open. */
  elsewhere: z.object({
    waitingCount: z.number().int().nonnegative(),
    receiptsMissingCount: z.number().int().nonnegative(),
  }),
  /** Entries dated in one month and posted in another; one side is always this month. */
  late: z.array(
    z.object({ datedMonth: periodCode, postedMonth: periodCode, entryCount: z.number().int().positive() }),
  ),
  /** Newest first. */
  events: z.array(periodEvent),
});

export type PeriodDetailResponse = z.infer<typeof periodDetailResponse>;
export type PendingApprovalItem = z.infer<typeof pendingApprovalItem>;
export type PendingApprovalsResponse = z.infer<typeof pendingApprovalsResponse>;
export type PeriodRead = z.infer<typeof periodRead>;
export type PeriodsResponse = z.infer<typeof periodsResponse>;

/** `GET /v1/finance/summary`: the shell's agency narrows it like the entries list. */
export const financeSummaryQuery = z.object({
  branchId: z.uuid().optional(),
});

/**
 * The Money page's overview (#314), counted over the same rows the entries
 * list would show the caller (`readableEntrySql`). Amounts are in the
 * workspace currency only, so a total is never a mix.
 */
export const financeSummaryResponse = z.object({
  currency: z.string(),
  /** The current business month, `YYYY-MM`, that `out` and `in` cover. */
  month: monthCode,
  /**
   * Accounting months before `month` still OPEN, oldest first: what the lead
   * says is not locked yet (#526). `month` itself is left out, open or not.
   */
  unlockedPeriodCodes: z.array(periodCode),
  /** Latest LOCKED accounting month; null when there is none. */
  lastLockedPeriodCode: z.string().nullable(),
  /** Signed ledger totals (POSTED + REVERSED) by economic date in `month`. */
  outMinor: z.number().int(),
  inMinor: z.number().int(),
  /** What `evidence=MISSING` on the entries list returns. */
  missingReceipt: z.object({
    count: z.number().int().nonnegative(),
    oldestEconomicDate: z.iso.date().nullable(),
  }),
  /**
   * Pending entries the caller may decide: never their own submission, never
   * above their approval band. Null for a role that decides nothing.
   */
  waiting: z
    .object({
      count: z.number().int().nonnegative(),
      amountMinor: z.number().int().nonnegative(),
      oldestSubmittedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
});

export type FinanceSummaryResponse = z.infer<typeof financeSummaryResponse>;
