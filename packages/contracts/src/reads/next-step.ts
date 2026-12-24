import { z } from "zod";
import { ROLES } from "../roles.js";

/** The commands after which somebody else may have something to do. */
export const NEXT_STEP_COMMANDS = [
  "record-expense",
  "record-revenue",
  "report-issue",
  "create-work-order",
  "approve-work-order",
  "complete-work-order",
  "approve-work-order-closure",
  "count-stock",
  "submit-purchase-order",
  "submit-transfer-order",
  "approve-purchase-order",
  "approve-transfer-order",
  "dispatch-transfer",
] as const;
export const nextStepCommand = z.enum(NEXT_STEP_COMMANDS);

/**
 * What the next person does. PLAN_REPAIR is the work order a reported problem
 * still needs before anyone repairs. RELEASE is putting a stopped vehicle back
 * on the road; the last three are the store's own work once somebody said yes.
 */
export const NEXT_STEP_KINDS = [
  "DECIDE_ENTRY",
  "DECIDE_WORK_ORDER",
  "PLAN_REPAIR",
  "REPAIR",
  "DECIDE_WORK_ORDER_CLOSURE",
  "RELEASE",
  "DECIDE_STOCK_COUNT",
  "DECIDE_PURCHASE_ORDER",
  "DECIDE_TRANSFER_ORDER",
  "RECEIVE_PURCHASE_ORDER",
  "SEND_TRANSFER",
  "RECEIVE_TRANSFER",
] as const;

const queryBoolean = z.enum(["true", "false"]).transform((value) => value === "true");

/**
 * `GET /v1/next-step`: who acts after a command. Asked before sending, it
 * says who will be asked; asked with `waiting`, it names who decides a record
 * that already waits, and `makerId` is the member who recorded it, because
 * nobody decides their own.
 */
export const nextStepQuery = z.strictObject({
  after: nextStepCommand,
  amountMinor: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  categoryCode: z.string().min(1).max(40).optional(),
  /** The largest cost line `complete-work-order` books: each one is judged by the rules of an expense. */
  costLineMinor: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /**
   * The branch the record is filed under; a transfer's is the one the parts
   * leave, and the one they reach once they are sent.
   */
  branchCode: z.string().min(1).max(40).optional(),
  /** Names the branch through the vehicle, for commands that carry no branch. */
  assetId: z.uuid().optional(),
  /** The vehicle stops, or is stopped: someone has to put it back on the road. */
  vehicleStops: queryBoolean.optional(),
  /** The count says what the store already says: nobody has to decide it. */
  countMatches: queryBoolean.optional(),
  waiting: queryBoolean.optional(),
  /** Who recorded what waits; after `approve-work-order-closure`, who declared the work done. */
  makerId: z.uuid().optional(),
});

export const nextStepPerson = z.object({
  /** First name and last initial: "Nadège B.". */
  name: z.string().min(1),
  role: z.enum(ROLES),
  isYou: z.boolean(),
});

export const nextStep = z.object({
  kind: z.enum(NEXT_STEP_KINDS),
  /** Everyone named may do it, not all of them. Empty: nobody in the company can yet. */
  people: z.array(nextStepPerson).max(3),
  /** How many more may do it beyond `people`. */
  others: z.number().int().min(0),
});

/** The steps still to come, in order. Empty when nobody has anything to do. */
export const nextStepResponse = z.object({ steps: z.array(nextStep) });

export type NextStepCommand = z.infer<typeof nextStepCommand>;
export type NextStepKind = (typeof NEXT_STEP_KINDS)[number];
export type NextStepQuery = z.infer<typeof nextStepQuery>;
export type NextStepPerson = z.infer<typeof nextStepPerson>;
export type NextStep = z.infer<typeof nextStep>;
export type NextStepResponse = z.infer<typeof nextStepResponse>;
