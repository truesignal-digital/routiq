import { z } from "zod";
import { cancellationReasonCode } from "../commands/reverse-entry.js";
import { PAYMENT_DIRECTIONS, PAYMENT_METHODS, SETTLEMENT_PAID_BY } from "../commands/payments.js";
import { moneyMinor } from "../envelope.js";
import type { Role } from "../roles.js";
import { historyActor } from "./history.js";
import { listQuery, listResponse } from "./list.js";
import { recordArtifact } from "./artifacts.js";

/**
 * What is still owed after a repair, and what was paid (ADR-0019,
 * docs/specs/payments.md). Amounts are positive minor units; the direction or
 * the kind says which way the money goes. An expense recorded before anyone was
 * asked has no settlement: it is neither paid nor owed here.
 */

/** Everything still owed in their branches; a technician reads only their own. */
export const OWED_READER_ROLES = ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN"] as const satisfies readonly Role[];

/** Who may say who paid for a repair, and so who picks the person. */
export const SETTLEMENT_RECORDER_ROLES = ["DIRECTOR", "ADMIN", "TECHNICIAN"] as const satisfies readonly Role[];

/** Who hands money over or takes it back. */
export const PAYMENT_RECORDER_ROLES = ["DIRECTOR", "FINANCE", "CASHIER"] as const satisfies readonly Role[];
export const PAYMENT_CANCELLER_ROLES = ["DIRECTOR", "FINANCE"] as const satisfies readonly Role[];

/**
 * `GIVE` and `TAKE_BACK` are between the company and one of its people, `PAY`
 * is a garage or a shop.
 */
export const OWED_KINDS = ["GIVE", "TAKE_BACK", "PAY"] as const;
export type OwedKind = (typeof OWED_KINDS)[number];

// Built inside pure calls, like fleet-attention: the web reads these by type.

/** Who the money goes to or comes from; `NOT_NAMED` when nobody said who is owed. */
export const settlementParty = /* @__PURE__ */ (() =>
  z.discriminatedUnion("kind", [
    /** `personId` is null when the member has no person on the list. */
    z.object({ kind: z.literal("PERSON"), personId: z.uuid().nullable(), name: z.string() }),
    z.object({ kind: z.literal("SUPPLIER"), supplierId: z.uuid(), name: z.string() }),
    z.object({ kind: z.literal("NAME"), name: z.string() }),
    z.object({ kind: z.literal("NOT_NAMED") }),
  ]))();
export type SettlementParty = z.infer<typeof settlementParty>;

const amount = /* @__PURE__ */ (() => moneyMinor.nonnegative())();

/** One payment, or the cancellation of one: the same amount the other way. */
export const settlementPayment = /* @__PURE__ */ (() =>
  z.object({
    id: z.uuid(),
    direction: z.enum(PAYMENT_DIRECTIONS),
    /** Signed: a cancellation carries the negated amount. */
    amountMinor: moneyMinor,
    method: z.enum(PAYMENT_METHODS),
    reference: z.string().nullable(),
    /** The day the money changed hands. */
    paidOn: z.iso.date(),
    /** The day it counts for: later than `paidOn` when that month was closed. */
    countsOn: z.iso.date(),
    note: z.string().nullable(),
    recordedBy: historyActor,
    recordedAt: z.iso.datetime(),
    /** Set on a cancellation: the payment it cancels, and why. */
    reversesPaymentId: z.uuid().nullable(),
    reasonCode: cancellationReasonCode.nullable(),
    reasonText: z.string().nullable(),
    /** Set on a payment that was cancelled. */
    cancelledByPaymentId: z.uuid().nullable(),
    files: z.array(recordArtifact),
  }))();
export type SettlementPayment = z.infer<typeof settlementPayment>;

/** What is owed right now, or null when nothing is. */
const owedNow = /* @__PURE__ */ (() =>
  z.object({ kind: z.enum(OWED_KINDS), amountMinor: moneyMinor.positive() }).nullable())();

const settlementFields = /* @__PURE__ */ (() => ({
  settlementId: z.uuid(),
  paidBy: z.enum(SETTLEMENT_PAID_BY),
  party: settlementParty,
  branchId: z.uuid(),
  currency: z.string().length(3),
  /** Cash handed over before the work; null unless the cash desk paid. */
  cashGivenMinor: amount.nullable(),
  /** The approved cost this answer covers. */
  costMinor: moneyMinor,
  /** Recorded but not approved yet: it owes nothing until then. */
  waitingMinor: amount,
  /** Money out less money in since, cancellations included. */
  paidMinor: moneyMinor,
  /** Everything handed over so far: the cash given before the work, then `paidMinor`. */
  paidOutMinor: moneyMinor,
  /**
   * The cost `paidOutMinor` is held against, so the two differ by exactly what
   * is owed. It is the approved cost, except that cash already spent on a
   * refused or cancelled line stays spent. Says nothing while a cost waits.
   */
  settledCostMinor: moneyMinor,
  /** When somebody said who paid. */
  since: z.iso.datetime(),
  /** The caller is the person concerned, so somebody else confirms. */
  isYou: z.boolean(),
  /** The caller may record this payment now. */
  canPay: z.boolean(),
}))();

/** Who paid for one repair, what was paid since and what is left. */
export const settlementState = /* @__PURE__ */ (() =>
  z.object({
    ...settlementFields,
    owed: owedNow,
    /** Oldest first, cancellations included. */
    payments: z.array(settlementPayment),
    /** The caller may cancel a payment made on it. */
    canCancelPayments: z.boolean(),
  }))();
export type SettlementState = z.infer<typeof settlementState>;

export const owedItem = /* @__PURE__ */ (() =>
  z.object({
    ...settlementFields,
    owed: owedNow.unwrap(),
    /** The repair it paid for: its first cost line's vehicle and work order. */
    asset: z.object({ id: z.uuid(), assetCode: z.string() }).nullable(),
    workOrder: z
      .object({ id: z.uuid(), number: z.number().int().positive().nullable(), description: z.string() })
      .nullable(),
    /** The first expense it covers, to open when there is no work order. */
    entryId: z.uuid(),
  }))();
export type OwedItem = z.infer<typeof owedItem>;

export const OWED_SORT_FIELDS = ["since"] as const;

/** `GET /v1/finance/owed`: what is still owed, the oldest first. */
export const owedQuery = /* @__PURE__ */ (() =>
  listQuery(
    {
      branchId: z.uuid().optional(),
      kind: z.enum(OWED_KINDS).optional(),
      assetId: z.uuid().optional(),
      /** In the name of the person or the supplier, the vehicle's code or the repair. */
      q: z.string().trim().min(1).max(80).optional(),
    },
    { sortFields: OWED_SORT_FIELDS },
  ))();
export type OwedQuery = z.output<typeof owedQuery>;

export const owedResponse = /* @__PURE__ */ (() =>
  listResponse(owedItem).extend({
    /** Everything the filters keep, per kind and currency, not only this page. */
    totals: z.array(
      z.object({
        kind: z.enum(OWED_KINDS),
        currency: z.string().length(3),
        count: z.number().int().positive(),
        amountMinor: moneyMinor.positive(),
      }),
    ),
  }))();
export type OwedResponse = z.infer<typeof owedResponse>;

/** `GET /v1/finance/owed/:settlementId`: one answer, paid in full or not. */
export const owedDetailResponse = /* @__PURE__ */ (() =>
  z.object({
    ...settlementState.shape,
    asset: owedItem.shape.asset,
    workOrder: owedItem.shape.workOrder,
    entryId: z.uuid(),
  }))();
export type OwedDetailResponse = z.infer<typeof owedDetailResponse>;

/** One payment and what it was for. A cancelled one stays listed and says so. */
export const paymentListItem = /* @__PURE__ */ (() =>
  z.object({
    id: z.uuid(),
    settlementId: z.uuid(),
    direction: z.enum(PAYMENT_DIRECTIONS),
    amountMinor: moneyMinor,
    currency: z.string().length(3),
    method: z.enum(PAYMENT_METHODS),
    paidOn: z.iso.date(),
    party: settlementParty,
    branchId: z.uuid(),
    cancelled: z.boolean(),
    asset: owedItem.shape.asset,
    workOrder: owedItem.shape.workOrder,
  }))();
export type PaymentListItem = z.infer<typeof paymentListItem>;

/**
 * `GET /v1/finance/payments`: the payments on the settlements the caller may
 * read, the last recorded first. `search` reads the name, the vehicle's code,
 * the repair and the payment's reference.
 */
export const paymentListQuery = /* @__PURE__ */ (() =>
  listQuery(
    { search: z.string().trim().max(80).optional(), branchId: z.uuid().optional() },
    { defaultLimit: 50 },
  ))();
export const paymentListResponse = /* @__PURE__ */ (() => listResponse(paymentListItem))();
export type PaymentListQuery = z.output<typeof paymentListQuery>;
export type PaymentListResponse = z.infer<typeof paymentListResponse>;

/** `GET /v1/finance/settlement-people`: who may have paid, the caller apart. */
export const settlementPeopleResponse = /* @__PURE__ */ (() =>
  z.object({
    me: z.object({ personId: z.uuid().nullable(), name: z.string() }),
    people: z.array(z.object({ personId: z.uuid(), name: z.string() })),
  }))();
export type SettlementPeopleResponse = z.infer<typeof settlementPeopleResponse>;
