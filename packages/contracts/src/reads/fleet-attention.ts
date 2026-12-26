import { z } from "zod";
import { moneyMinor } from "../envelope.js";
import type { Role } from "../roles.js";
import { attentionSeverity } from "./asset-workspace.js";
import { monthCode } from "./finance.js";
import { nextStepPerson } from "./next-step.js";

/**
 * The Overviews' To do and Coming up (#661, dashboards.html#home): the
 * attention items of every vehicle the caller can see, plus the money waiting
 * on them and the month still to close. Computed by the server inside the
 * caller's whole Branch Scope. The Ambient Branch never narrows them
 * (CONTEXT.md: attention counts the whole Branch Scope), and each response
 * says so in `scope`.
 *
 * Rows carry codes and facts, never sentences: the web words each code.
 */

/**
 * To do rows, in the order the server ranks them: safety, then the decisions
 * somebody waits on, then the work already agreed, then money. Safety rows most severe first (CRITICAL,
 * WARNING), then in this code order, then oldest first; the others in code
 * order, the largest amount first.
 */
export const TODO_SAFETY_CODES = [
  /** A vehicle off the road: one row per open grounding. */
  "VEHICLE_GROUNDED",
  /** A reported problem no live work order covers, outside a grounding (the grounded row speaks for that one). */
  "ISSUE_UNPLANNED",
  "DOCUMENT_EXPIRED",
  /** Expires within DOCUMENT_EXPIRING_WINDOW_DAYS, the truck page's own window. */
  "DOCUMENT_EXPIRING",
] as const;

/**
 * Records outside Money that wait for the caller's yes, never their own. One
 * of a kind is named and opened; several are counted and open their list.
 */
export const TODO_DECISION_CODES = [
  /** Work orders above the approval limit, per currency. */
  "WORK_ORDERS_TO_APPROVE",
  /** Repairs somebody declared finished. */
  "REPAIRS_TO_APPROVE",
  "PURCHASE_ORDERS_TO_APPROVE",
  "TRANSFERS_TO_APPROVE",
  /** Store counts that differ from the system. */
  "COUNTS_TO_APPROVE",
] as const;

/**
 * Work already agreed that waits for the caller's hands: the repair to do, the
 * delivery to count, the transfer to send or receive. Named and counted like
 * the decisions.
 */
export const TODO_WORK_CODES = [
  /** Approved work orders, until somebody says the repair is finished. */
  "REPAIRS_TO_FINISH",
  /** Approved purchase orders with something still to come. */
  "DELIVERIES_TO_RECEIVE",
  /** Transfers on the road to one of the caller's stores. */
  "TRANSFERS_TO_RECEIVE",
  /** Approved transfers still in one of the caller's stores. */
  "TRANSFERS_TO_SEND",
  /** Transfers that arrived with something missing. */
  "TRANSFERS_TO_SETTLE",
  /** Store counts the stock moved past: approving is refused, so they are rejected and made again. */
  "COUNTS_TO_REDO",
  /** Refused purchase orders, to correct or cancel. */
  "ORDERS_TO_CORRECT",
  /** The caller's own repair costs refused lately and not recorded again: one row per work order. */
  "COSTS_REFUSED",
  /** The same for a caller who reads entries: one row per entry. */
  "ENTRIES_REFUSED",
] as const;

/** What the Maintenance page asks for: every row about a problem or a repair. */
export const TODO_REPAIR_CODES = [
  "VEHICLE_GROUNDED",
  "ISSUE_UNPLANNED",
  "WORK_ORDERS_TO_APPROVE",
  "REPAIRS_TO_APPROVE",
  "REPAIRS_TO_FINISH",
  "COSTS_REFUSED",
] as const;

/** Of those, the ones the Maintenance inbox shows itself (#885). */
export const TODO_INBOX_CODES = [
  "VEHICLE_GROUNDED",
  "ISSUE_UNPLANNED",
  "WORK_ORDERS_TO_APPROVE",
  "REPAIRS_TO_APPROVE",
  "REPAIRS_TO_FINISH",
] as const;

export const TODO_PAYMENT_CODES = [
  /** Money to hand to one of the company's people: what they paid themselves, or the cash that fell short (ADR-0019). */
  "MONEY_TO_GIVE",
  /** Cash one of them was given and did not spend. */
  "MONEY_TO_TAKE_BACK",
  /** A repair no one has paid the garage or the shop for. */
  "MONEY_TO_PAY",
] as const;

export const TODO_MONEY_CODES = [
  ...TODO_PAYMENT_CODES,
  /** Entries the caller may decide, revenue and expenses apart, per currency: count, amount, oldest. */
  "ENTRIES_AWAITING_APPROVAL",
  /** Entries waiting for somebody else's yes, summed the same way; `waitsFor` names who. */
  "ENTRIES_WITH_OTHERS",
  /** Entries still waiting for a receipt while their month is open, per currency. */
  "ENTRIES_EVIDENCE_MISSING",
  /** The latest past month still OPEN, with what stands in the way of closing it. */
  "PERIOD_OPEN",
  /**
   * A vehicle spending more than FUEL_OUTLIER_PERCENT above the fleet median on
   * fuel per km this month (#668): its fuel per km, the median, the percent.
   */
  "FUEL_PER_KM_HIGH",
] as const;

// Every schema below is built inside a pure call: the web reads these shapes by
// their types only, and a bundler keeps every argument of a top-level zod call,
// so written flat they would ship in the first load unused.

export const TODO_CODES = /* @__PURE__ */ (() =>
  [...TODO_SAFETY_CODES, ...TODO_DECISION_CODES, ...TODO_WORK_CODES, ...TODO_MONEY_CODES] as const)();
export const todoCode = /* @__PURE__ */ (() => z.enum(TODO_CODES))();
export type TodoCode = z.infer<typeof todoCode>;

/**
 * Who each To do row waits on: a row is work, so it goes only to the roles
 * that do it, or that have to chase it (`ENTRIES_WITH_OTHERS`). The approvals and new-problem rows follow the navigation counts
 * (NAV_COUNT_ROLES); closing a month follows lock-period; receipts reach the
 * counter too. The driver has My day instead of a To do.
 */
export const TODO_ROLES = {
  VEHICLE_GROUNDED: ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"],
  ISSUE_UNPLANNED: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  DOCUMENT_EXPIRED: ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"],
  DOCUMENT_EXPIRING: ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"],
  WORK_ORDERS_TO_APPROVE: ["DIRECTOR", "ADMIN"],
  REPAIRS_TO_APPROVE: ["DIRECTOR", "ADMIN"],
  PURCHASE_ORDERS_TO_APPROVE: ["DIRECTOR", "ADMIN"],
  TRANSFERS_TO_APPROVE: ["DIRECTOR", "ADMIN"],
  COUNTS_TO_APPROVE: ["DIRECTOR", "ADMIN"],
  /** A Director may do these too, but nobody waits for the Director to. */
  REPAIRS_TO_FINISH: ["ADMIN", "TECHNICIAN"],
  DELIVERIES_TO_RECEIVE: ["ADMIN", "TECHNICIAN"],
  TRANSFERS_TO_RECEIVE: ["ADMIN", "TECHNICIAN"],
  TRANSFERS_TO_SEND: ["ADMIN", "TECHNICIAN"],
  TRANSFERS_TO_SETTLE: ["DIRECTOR", "ADMIN"],
  COUNTS_TO_REDO: ["DIRECTOR", "ADMIN"],
  ORDERS_TO_CORRECT: ["ADMIN", "TECHNICIAN"],
  /** A technician reads no entry (ENTRY_READER_ROLES), so the work order says why. The counter and the driver have theirs on their own first page. */
  COSTS_REFUSED: ["TECHNICIAN"],
  ENTRIES_REFUSED: ["ADMIN", "FINANCE"],
  /** The people who pay (record-payment), never the person concerned. The cash desk holds no bank account, so a garage is Finance's. */
  MONEY_TO_GIVE: ["FINANCE", "CASHIER"],
  MONEY_TO_TAKE_BACK: ["FINANCE", "CASHIER"],
  MONEY_TO_PAY: ["FINANCE"],
  ENTRIES_AWAITING_APPROVAL: ["DIRECTOR", "FINANCE"],
  ENTRIES_WITH_OTHERS: ["DIRECTOR", "ADMIN", "FINANCE"],
  ENTRIES_EVIDENCE_MISSING: ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER"],
  PERIOD_OPEN: ["DIRECTOR", "FINANCE"],
  /** The roles that read vehicle money (canReadLedger), who see fuel per km. */
  FUEL_PER_KM_HIGH: ["DIRECTOR", "ADMIN", "FINANCE"],
} as const satisfies Record<TodoCode, readonly Role[]>;

export function todoWaitsOn(code: TodoCode, role: Role): boolean {
  return (TODO_ROLES[code] as readonly Role[]).includes(role);
}

/** Every role some To do row waits on: the read's own gate. */
export const TODO_READER_ROLES = ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN"] as const satisfies readonly Role[];

export const COMING_UP_CODES = [
  /** A current document expiring inside the window, not yet expired (expired ones are To do). */
  "DOCUMENT_DUE",
  /** PLANNED trips starting inside the window, and how many still have no vehicle. Scheduling only. */
  "TRIPS_PLANNED",
] as const;
export const comingUpCode = /* @__PURE__ */ (() => z.enum(COMING_UP_CODES))();
export type ComingUpCode = z.infer<typeof comingUpCode>;

export const COMING_UP_ROLES = {
  DOCUMENT_DUE: ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"],
  /** The planners (PLANNING_ROLES, ADR-0012 §7). */
  TRIPS_PLANNED: ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"],
} as const satisfies Record<ComingUpCode, readonly Role[]>;

export function comingUpWaitsOn(code: ComingUpCode, role: Role): boolean {
  return (COMING_UP_ROLES[code] as readonly Role[]).includes(role);
}

export const COMING_UP_READER_ROLES = ["DIRECTOR", "ADMIN", "FINANCE", "TECHNICIAN"] as const satisfies readonly Role[];

/**
 * Facts ROUTIQ does not record yet, so Coming up cannot count them. The web
 * says they were not counted; it never shows an empty list as "nothing due".
 * SERVICE_DUE_BY_KM: no service interval is recorded per vehicle, so no
 * service can be due by km (dashboards.html#home, "where known").
 */
export const COMING_UP_NOT_COUNTED = ["SERVICE_DUE_BY_KM"] as const;
export const comingUpNotCounted = /* @__PURE__ */ (() => z.enum(COMING_UP_NOT_COUNTED))();

/** Days ahead Coming up looks: the Dashboard's 14, the Trucks Overview's 30. */
export const COMING_UP_WINDOWS = [14, 30] as const;

/** At most this many rows; `totalCount` says how many there were. */
export const FLEET_ATTENTION_ROW_LIMIT = 50;

/**
 * Where a row leads. A record kind with its id, or a list kind (id null) for
 * rows that sum several records: the approvals queue, the entries missing a
 * receipt, the planning board, the repairs, orders and counts that wait.
 */
export const FLEET_ATTENTION_RECORD_KINDS = [
  "asset",
  "operational_issue",
  "document",
  "posting_period",
  "work_order",
  "purchase_order",
  "transfer_order",
  "financial_entry",
  "expense_settlement",
] as const;
export const FLEET_ATTENTION_LIST_KINDS = [
  "approvals",
  "entries_evidence_missing",
  "planning",
  "work_orders_to_approve",
  "work_orders_to_finish",
  "purchase_orders",
  "transfer_orders",
  "stock_counts",
  "owed",
] as const;

export const fleetAttentionLink = /* @__PURE__ */ (() => {
  const recordLink = z.object({
    kind: z.enum(FLEET_ATTENTION_RECORD_KINDS),
    id: z.uuid(),
    /** Document number, or the period's YYYY-MM; null where the record has none. */
    number: z.string().nullable(),
  });
  const listLink = z.object({
    kind: z.enum(FLEET_ATTENTION_LIST_KINDS),
    id: z.null(),
    number: z.null(),
  });
  return z.discriminatedUnion("kind", [recordLink, listLink]);
})();

/** The vehicle a row is about; null on rows that sum across vehicles. */
const rowAsset = /* @__PURE__ */ (() => z.object({ id: z.uuid(), assetCode: z.string() }).nullable())();

/**
 * What the lens was: the caller's whole Branch Scope, never the Ambient
 * Branch. A `branchId` in the query is ignored, and `ambientBranch` says so.
 */
export const fleetAttentionScope = /* @__PURE__ */ (() =>
  z.object({
    ambientBranch: z.literal("IGNORED"),
    /** The branches counted: every one, or the caller's list. */
    branchIds: z.union([z.literal("ALL"), z.array(z.uuid())]),
  }))();

/**
 * `GET /v1/todo?oneRowPerVehicle=true`: a vehicle keeps its first row, and every
 * problem nobody planned. Without it, every record has its own row: how the
 * fleet's document list reads them.
 * `about=repairs` leaves the other rows out before a vehicle's rows are folded,
 * so an expired document never hides its problem. `about=besides-inbox` is the
 * reverse, for whoever reads the repairs in the Maintenance inbox: what the
 * inbox does not hold.
 */
export const todoQuery = /* @__PURE__ */ (() =>
  z.object({
    oneRowPerVehicle: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .default(false),
    about: z.enum(["repairs", "besides-inbox"]).optional(),
  }))();
export type TodoQuery = z.output<typeof todoQuery>;

export const todoRow = /* @__PURE__ */ (() =>
  z.object({
    code: todoCode,
    severity: attentionSeverity,
    link: fleetAttentionLink,
    asset: rowAsset,
    /** The row's branch; null on rows that sum across branches. */
    branchId: z.uuid().nullable(),
    /** Since when this needs attention: the oldest record behind a summed row. */
    since: z.iso.datetime(),
    /**
     * Who acts next when it is not the caller, and how many more may. Absent
     * when the caller can; no names when nobody in the company can yet.
     */
    waitsFor: z
      .object({ people: z.array(nextStepPerson), others: z.number().int().nonnegative() })
      .optional(),
    /** Allowlisted facts for the sentence; every key optional. */
    params: z
      .object({
        /** Sum of the rows behind a summed row; one row per currency. */
        count: z.number().int().positive(),
        /** A summed row about vehicles: their codes, the one waiting longest first. */
        assetCodes: z.array(z.string()),
        /** Waiting entries: money in or money out. */
        direction: z.enum(["REVENUE", "EXPENSE"]),
        /** Waiting entries: who the oldest one was paid to or came from; `description` and the category say what for. */
        paidTo: z.string(),
        /** Waiting entries: the day the oldest one is dated; `since` is the day it was recorded. */
        economicDate: z.iso.date(),
        amountMinor: moneyMinor,
        currency: z.string().length(3),
        /** Whole business days since `since`. */
        days: z.number().int().nonnegative(),
        description: z.string().max(140),
        safetyCritical: z.boolean(),
        categoryLabelFr: z.string(),
        categoryLabelEn: z.string(),
        /** VEHICLE_GROUNDED: a live work order covers the grounding problem. */
        workOrderPlanned: z.boolean(),
        /** VEHICLE_GROUNDED: the repair is done and the vehicle waits to be released. */
        readyForRelease: z.boolean(),
        documentTypeLabelFr: z.string(),
        documentTypeLabelEn: z.string(),
        expiresAt: z.iso.date(),
        /** Days from the business date to expiry; negative once expired. */
        daysLeft: z.number().int(),
        /** PERIOD_OPEN: the month, its waiting entries and its missing receipts. */
        periodCode: monthCode,
        submittedCount: z.number().int().nonnegative(),
        evidenceMissingCount: z.number().int().nonnegative(),
        /** PERIOD_OPEN: older past months also still open. */
        olderOpenCount: z.number().int().nonnegative(),
        /** FUEL_PER_KM_HIGH: the vehicle's fuel per km is `amountMinor`; this is the fleet median. */
        medianMinor: moneyMinor,
        /** FUEL_PER_KM_HIGH: whole percent above the median. */
        percentAbove: z.number().int().positive(),
        /** One purchase order, transfer or count that waits: what names it. */
        supplierName: z.string(),
        fromBranch: z.string(),
        toBranch: z.string(),
        itemName: z.string(),
      })
      .partial(),
  }))();

export const todoResponse = /* @__PURE__ */ (() =>
  z.object({
    /** Today in the workspace timezone: what days and expiry were judged against. */
    businessDate: z.iso.date(),
    scope: fleetAttentionScope,
    rows: z.array(todoRow).max(FLEET_ATTENTION_ROW_LIMIT),
    /** Rows before the limit. */
    totalCount: z.number().int().nonnegative(),
  }))();

export const comingUpQuery = /* @__PURE__ */ (() =>
  z.object({
    days: z.coerce
      .number()
      .int()
      .refine((days) => (COMING_UP_WINDOWS as readonly number[]).includes(days))
      .default(14),
  }))();

export const comingUpRow = /* @__PURE__ */ (() =>
  z.object({
    code: comingUpCode,
    link: fleetAttentionLink,
    asset: rowAsset,
    branchId: z.uuid().nullable(),
    /** The day it falls due: the expiry, or the first planned start. */
    dueDate: z.iso.date(),
    params: z
      .object({
        documentTypeLabelFr: z.string(),
        documentTypeLabelEn: z.string(),
        daysLeft: z.number().int().nonnegative(),
        plannedCount: z.number().int().positive(),
        withoutVehicleCount: z.number().int().nonnegative(),
      })
      .partial(),
  }))();

export const comingUpResponse = /* @__PURE__ */ (() =>
  z.object({
    businessDate: z.iso.date(),
    windowDays: z.union([z.literal(14), z.literal(30)]),
    scope: fleetAttentionScope,
    /** Soonest first. */
    rows: z.array(comingUpRow).max(FLEET_ATTENTION_ROW_LIMIT),
    totalCount: z.number().int().nonnegative(),
    /** What could not be counted because ROUTIQ does not record it. */
    notCounted: z.array(comingUpNotCounted),
  }))();

export type FleetAttentionLink = z.infer<typeof fleetAttentionLink>;
export type TodoRow = z.infer<typeof todoRow>;
export type TodoResponse = z.infer<typeof todoResponse>;
export type ComingUpQuery = z.infer<typeof comingUpQuery>;
export type ComingUpRow = z.infer<typeof comingUpRow>;
export type ComingUpResponse = z.infer<typeof comingUpResponse>;
