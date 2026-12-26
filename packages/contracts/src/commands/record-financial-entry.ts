import { z } from "zod";
import { commandEnvelope, currencyCode, moneyMinor } from "../envelope.js";
import { expenseSettlementInput } from "./payments.js";

const positiveMoneyMinor = moneyMinor.positive().max(Number.MAX_SAFE_INTEGER);

export const financialEntryPostingPayload = z.object({
  assetId: z.uuid().optional(),
  /**
   * Attributes the cost to a job as well as to the truck — the mid-trip expense
   * a clerk records from the activity, without waiting for the sheet at close.
   */
  activityId: z.uuid().optional(),
  /**
   * Attributes the cost to a work order — how labour and parts reach the
   * chronologie of the repair that incurred them (§4.2). Same shape as
   * activityId: a dimension on the line, never a second entry.
   */
  workOrderId: z.uuid().optional(),
  amountMinor: positiveMoneyMinor,
  assetAttribution: z.enum(["DIRECT", "ALLOCATED"]).default("DIRECT"),
});

/**
 * Shared shape for record-revenue.v1 / record-expense.v1 (§4.2). Client amounts
 * are always positive; the server signs reversal rows. Postings must sum to the
 * entry amount — enforced in the command layer, not here.
 */
export const financialEntryPayload = z.object({
  entryId: z.uuid(),
  branchCode: z.string().min(1).max(40),
  categoryCode: z.string().min(1).max(80),
  economicDate: z.iso.date(),
  counterpartyName: z.string().min(1).max(160).optional(),
  description: z.string().min(1).max(500).optional(),
  amountMinor: positiveMoneyMinor,
  currency: currencyCode.default("XAF"),
  paymentMethod: z.enum(["CASH", "MOMO", "OM", "BANK", "OTHER"]),
  paymentReference: z.string().min(1).max(160).optional(),
  sourceReference: z.string().min(1).max(160).optional(),
  estimateStatus: z.enum(["ACTUAL", "ESTIMATED"]).default("ACTUAL"),
  postings: z.array(financialEntryPostingPayload).min(1),
});

/** Litres of fuel, to one decimal, as the pump shows them (#766). */
export const fuelLitres = /* @__PURE__ */ (() => z.number().positive().max(99_999.9).multipleOf(0.1))();

/** The category code litres belong to; the pilot packs name it FUEL. */
export const FUEL_CATEGORY_CODE = "FUEL";

/**
 * record-expense v2 (#754, ADR-0016): the payee may be a supplier from the
 * list. The server writes the supplier's current name into `counterpartyName`
 * itself, so a v2 payload naming a supplier leaves `counterpartyName` out.
 */
export const recordExpenseV2Payload = /* @__PURE__ */ financialEntryPayload.extend({
  supplierId: z.uuid().optional(),
});
/**
 * record-expense v3 (#766): a fuel expense may say how many litres it bought.
 * Refused on any other category. Left out, the entry reads "Litres not
 * recorded": nothing works them out from the amount.
 */
export const recordExpenseV3Payload = /* @__PURE__ */ recordExpenseV2Payload.extend({
  litres: fuelLitres.optional(),
});
/**
 * record-expense v4 (ADR-0019): who paid, on an expense that names a work order
 * and nowhere else. This is the garage's bill that arrives after the repair.
 * With an answer the server sets the payment method and ignores `paymentMethod`.
 */
export const recordExpensePayload = recordExpenseV3Payload.extend({
  settlement: expenseSettlementInput.optional(),
});
/** v1, frozen as shipped: free-text payee only. Kept for queued envelopes. */
export const recordExpenseV1Payload = financialEntryPayload;
export const recordRevenuePayload = financialEntryPayload;

export const recordExpenseCommand = z.object({
  name: z.literal("record-expense"),
  version: z.literal(4),
  envelope: commandEnvelope,
  payload: recordExpensePayload,
});

export const recordExpenseV3Command = /* @__PURE__ */ z.object({
  name: z.literal("record-expense"),
  version: z.literal(3),
  envelope: commandEnvelope,
  payload: recordExpenseV3Payload,
});

export const recordExpenseV2Command = /* @__PURE__ */ z.object({
  name: z.literal("record-expense"),
  version: z.literal(2),
  envelope: commandEnvelope,
  payload: recordExpenseV2Payload,
});

export const recordExpenseV1Command = /* @__PURE__ */ z.object({
  name: z.literal("record-expense"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: recordExpenseV1Payload,
});

export const recordRevenueCommand = z.object({
  name: z.literal("record-revenue"),
  version: z.literal(1),
  envelope: commandEnvelope,
  payload: recordRevenuePayload,
});

export type RecordExpenseCommand = z.infer<typeof recordExpenseCommand>;
export type RecordExpenseV3Command = z.infer<typeof recordExpenseV3Command>;
export type RecordExpenseV2Command = z.infer<typeof recordExpenseV2Command>;
export type RecordExpenseV1Command = z.infer<typeof recordExpenseV1Command>;
export type RecordRevenueCommand = z.infer<typeof recordRevenueCommand>;
