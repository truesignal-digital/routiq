import { z } from "zod";
import { INVENTORY_UNITS } from "../commands/inventory-item.js";
import { ROLES } from "../roles.js";
import { historyActor } from "./history.js";

export const STOCK_OPEN_WORK_KINDS = ["COUNT", "PURCHASE_ORDER", "TRANSFER"] as const;
export type StockOpenWorkKind = (typeof STOCK_OPEN_WORK_KINDS)[number];

/**
 * The one thing that has to happen next to a stock record that is not
 * finished. `RECOUNT`: the store moved since the count, so approving it would
 * be refused; it is rejected and counted again. `CORRECT_ORDER`: a rejected
 * order may still be corrected or cancelled. `SETTLE_MISSING`: the
 * destination counted an arrival and some units are still missing. A rejected
 * transfer is finished, so it is not here.
 */
export const STOCK_OPEN_WORK_STEPS = [
  "DECIDE_COUNT",
  "RECOUNT",
  "DECIDE_ORDER",
  "CORRECT_ORDER",
  "RECEIVE_ORDER",
  "DECIDE_TRANSFER",
  "DISPATCH_TRANSFER",
  "CONFIRM_ARRIVAL",
  "SETTLE_MISSING",
] as const;
export type StockOpenWorkStep = (typeof STOCK_OPEN_WORK_STEPS)[number];

const branch = z.object({ id: z.uuid(), name: z.string() });

export const stockOpenWorkItem = z.object({
  kind: z.enum(STOCK_OPEN_WORK_KINDS),
  id: z.uuid(),
  /** The order's or transfer's number; a count has none. */
  number: z.number().int().positive().nullable(),
  step: z.enum(STOCK_OPEN_WORK_STEPS),
  /** Since when this step waits: the count, the submission, the decision, the dispatch or the last arrival. */
  waitingSince: z.iso.datetime({ offset: true }),
  /** The branch whose people take the step. */
  branch,
  /** Who may take it there, before anyone is ruled out for having done the step before. */
  roles: z.array(z.enum(ROLES)).nonempty(),
  /** Whether this caller may take it now, by the same rules as the command. */
  canAct: z.boolean(),
  /** Who did the step that this one waits on: counted, sent, decided or dispatched. */
  handedOverBy: historyActor,
  /** What was counted; null for an order or a transfer. */
  count: z
    .object({
      item: z.object({ id: z.uuid(), name: z.string(), unit: z.enum(INVENTORY_UNITS) }),
      countedQuantity: z.number().int().nonnegative(),
      systemQuantity: z.number().int(),
    })
    .nullable(),
  /** Who sells and for how much, and how much of it is in the store; null unless a purchase order. */
  order: z
    .object({
      supplierName: z.string(),
      totalMinor: z.number().int().nonnegative(),
      currency: z.literal("XAF"),
      orderedUnits: z.number().int().positive(),
      receivedUnits: z.number().int().nonnegative(),
    })
    .nullable(),
  /**
   * Both ends and the units; null unless a transfer. `itemCount` is how many
   * items are still in transit once dispatched, or asked for before that;
   * `onlyItem` names it, in its own unit, when there is just one.
   */
  transfer: z
    .object({
      source: branch,
      destination: branch,
      requestedUnits: z.number().int().nonnegative(),
      inTransitUnits: z.number().int().nonnegative(),
      itemCount: z.number().int().nonnegative(),
      onlyItem: z
        .object({ name: z.string(), unit: z.enum(INVENTORY_UNITS), quantity: z.number().int().positive() })
        .nullable(),
    })
    .nullable(),
});

/** How many open records of each kind the answer lists at most, the longest-waiting first. */
export const STOCK_OPEN_WORK_LIMIT = 100;

/** `GET /v1/stock/open-work?branchId=`; for a transfer, `branchId` is either end. */
export const stockOpenWorkQuery = z.object({ branchId: z.uuid().optional() });

/**
 * Every count, purchase order and transfer of the caller's branches that waits
 * for someone, the caller's own first, then the longest-waiting. `kinds` is
 * what the answer covers: a kind that is missing is one this caller does not
 * read, or a module that is off, and says nothing about whether work waits
 * there. `complete` is false when a kind had more than the limit.
 */
export const stockOpenWorkResponse = z.object({
  asOf: z.iso.datetime(),
  kinds: z.array(z.enum(STOCK_OPEN_WORK_KINDS)),
  complete: z.boolean(),
  items: z.array(stockOpenWorkItem),
});

export type StockOpenWorkItem = z.infer<typeof stockOpenWorkItem>;
export type StockOpenWorkResponse = z.infer<typeof stockOpenWorkResponse>;
