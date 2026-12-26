import { z } from "zod";
import { commandEnvelope, currencyCode, moneyMinor } from "../envelope.js";
import { cancellationReasonCode } from "./reverse-entry.js";

const positiveMoneyMinor = /* @__PURE__ */ moneyMinor.positive().max(Number.MAX_SAFE_INTEGER);

/**
 * Who paid for a repair (ADR-0019, docs/specs/payments.md).
 *
 * - `CASH_DESK`: the company's cash, given to the person before or during the work.
 * - `PERSON`: that person's own money, which the company gives back.
 * - `NOT_PAID`: nobody yet; a garage or a shop is still owed.
 */
export const SETTLEMENT_PAID_BY = ["CASH_DESK", "PERSON", "NOT_PAID"] as const;
export const settlementPaidBy = /* @__PURE__ */ z.enum(SETTLEMENT_PAID_BY);
export type SettlementPaidBy = (typeof SETTLEMENT_PAID_BY)[number];

/**
 * The answer itself, once for every cost line it covers. With no `personId` the
 * person is the member sending the command. Not paid with neither a supplier
 * nor a name is accepted with PAYEE_NOT_NAMED: the work is done, and Money
 * still shows the amount.
 */
export const expenseSettlementInput = /* @__PURE__ */ z.discriminatedUnion("paidBy", [
  /* @__PURE__ */ z.strictObject({
    paidBy: z.literal("CASH_DESK"),
    cashGivenMinor: positiveMoneyMinor,
  }),
  /* @__PURE__ */ z.strictObject({
    paidBy: z.literal("PERSON"),
    personId: z.uuid().optional(),
  }),
  /* @__PURE__ */ z
    .strictObject({
      paidBy: z.literal("NOT_PAID"),
      supplierId: z.uuid().optional(),
      payeeName: z.string().trim().min(1).max(160).optional(),
    })
    .refine((answer) => answer.supplierId === undefined || answer.payeeName === undefined, {
      message: "one_payee_only",
      path: ["payeeName"],
    }),
]);

export type ExpenseSettlementInput = z.infer<typeof expenseSettlementInput>;

/** `OUT` leaves the company, `IN` comes back to it. */
export const PAYMENT_DIRECTIONS = ["OUT", "IN"] as const;
export type PaymentDirection = (typeof PAYMENT_DIRECTIONS)[number];

export const PAYMENT_METHODS = ["CASH", "MOMO", "OM", "BANK", "OTHER"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** The cash desk holds cash and the two mobile wallets, never the bank account. */
export const CASH_DESK_PAYMENT_METHODS: readonly PaymentMethod[] = ["CASH", "MOMO", "OM"];

export const recordPaymentPayload = /* @__PURE__ */ z.strictObject({
  paymentId: z.uuid(),
  settlementId: z.uuid(),
  /** What the person saw on screen; refused when it is no longer the way the money goes. */
  direction: z.enum(PAYMENT_DIRECTIONS),
  amountMinor: positiveMoneyMinor,
  currency: currencyCode.default("XAF"),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().trim().min(1).max(160).optional(),
  paidOn: z.iso.date(),
  note: z.string().trim().min(1).max(500).optional(),
});

export const recordPaymentCommand = /* @__PURE__ */ z.object({
  name: z.literal("record-payment"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: recordPaymentPayload,
});

/** The reasons are those of cancelling an entry, so they are counted alike. */
export const reversePaymentPayload = /* @__PURE__ */ z
  .strictObject({
    reversalPaymentId: z.uuid(),
    originalPaymentId: z.uuid(),
    reasonCode: cancellationReasonCode,
    reasonText: z.string().trim().min(1).max(500).optional(),
  })
  .refine((payload) => payload.reasonCode !== "OTHER" || payload.reasonText !== undefined, {
    message: "reasonText is required when reasonCode is OTHER",
    path: ["reasonText"],
  });

export const reversePaymentCommand = /* @__PURE__ */ z.object({
  name: z.literal("reverse-payment"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: reversePaymentPayload,
});

export type RecordPaymentInput = z.input<typeof recordPaymentPayload>;
export type RecordPaymentPayload = z.infer<typeof recordPaymentPayload>;
export type RecordPaymentCommand = z.infer<typeof recordPaymentCommand>;
export type ReversePaymentPayload = z.infer<typeof reversePaymentPayload>;
export type ReversePaymentCommand = z.infer<typeof reversePaymentCommand>;
