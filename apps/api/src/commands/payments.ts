import {
  CASH_DESK_PAYMENT_METHODS,
  PAYMENT_CANCELLER_ROLES,
  PAYMENT_RECORDER_ROLES,
  recordPaymentPayload,
  reversePaymentPayload,
  type CommandEnvelope,
  type RecordPaymentPayload,
  type ReversePaymentPayload,
} from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { expenseSettlements, payments } from "../db/schema.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { workspaceTimezone } from "../reads/workspace-day.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandContext,
  type Tx,
} from "./dispatcher.js";
import { isPeriodLocked, periodCodeOf } from "./periods.js";
import { lockSettlement, requireSettlement } from "./settlements.js";

/**
 * Money that changed hands for a repair already recorded (ADR-0019). Neither
 * command writes an entry or a posting, so no total of the books can move.
 */

type PaymentRow = Required<typeof payments.$inferInsert>;

/** The day a payment counts for: its own, or today when that month is closed. A closed month stops no payment. */
async function countsOn(tx: Tx, ctx: CommandContext, paidOn: string, today: string): Promise<string> {
  return (await isPeriodLocked(tx, ctx, periodCodeOf(paidOn))) ? today : paidOn;
}

async function businessDate(tx: Tx, ctx: CommandContext): Promise<string> {
  return currentBusinessDate(new Date(), await workspaceTimezone(tx, ctx.workspaceId));
}

async function insertPayment(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  eventType: "payment.recorded" | "payment.cancelled",
  values: Omit<PaymentRow, "workspaceId" | "createdByCommandId" | "createdAt">,
): Promise<void> {
  const row: PaymentRow = {
    ...values,
    workspaceId: ctx.workspaceId,
    createdByCommandId: envelope.commandId,
    createdAt: new Date(),
  };
  await tx.insert(payments).values(row);
  await appendAuditEvent(tx, ctx, envelope, {
    eventType,
    entityType: "payment",
    entityId: row.id,
    afterState: {
      ...row,
      amountMinor: Number(row.amountMinor),
      createdAt: (row.createdAt as Date).toISOString(),
    },
    changedFields: Object.keys(row),
  });
}

registerCommand<RecordPaymentPayload>({
  name: "record-payment",
  version: 1,
  module: "FINANCE",
  allowedRoles: [...PAYMENT_RECORDER_ROLES],
  payloadSchema: recordPaymentPayload,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const [settlement] = await tx
        .select({ branchId: expenseSettlements.branchId })
        .from(expenseSettlements)
        .where(
          and(
            eq(expenseSettlements.workspaceId, ctx.workspaceId),
            eq(expenseSettlements.id, payload.settlementId),
          ),
        );
      return settlement ? [settlement.branchId] : [];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    await lockSettlement(tx, payload.settlementId);
    const settlement = await requireSettlement(tx, ctx, payload.settlementId);
    if (settlement.concernedPrincipalId === ctx.principalId) {
      throw new CommandError(403, "PAYMENT_TO_SELF", { settlementId: settlement.id });
    }
    if (ctx.role === "CASHIER" && !CASH_DESK_PAYMENT_METHODS.includes(payload.method)) {
      throw new CommandError(403, "PAYMENT_METHOD_NOT_ALLOWED", { method: payload.method });
    }
    const today = await businessDate(tx, ctx);
    if (payload.paidOn > today) {
      throw new CommandError(422, "VALIDATION_FAILED", {
        issues: [{ code: "custom", message: "IN_FUTURE", path: ["paidOn"] }],
      });
    }
    if (payload.currency !== settlement.currency) {
      throw new CommandError(422, "VALIDATION_FAILED", { issues: [{ code: "custom", path: ["currency"] }] });
    }
    const goesOut = payload.direction === "OUT";
    const owed = goesOut ? settlement.owedMinor : -settlement.owedMinor;
    if (owed < 0n) {
      throw new CommandError(409, "PAYMENT_WRONG_DIRECTION", { owedMinor: Number(-owed) });
    }
    if (BigInt(payload.amountMinor) > owed) {
      throw new CommandError(409, "PAYMENT_OVER_OWED", { owedMinor: Number(owed) });
    }

    await insertPayment(tx, ctx, envelope, "payment.recorded", {
      id: payload.paymentId,
      branchId: settlement.branchId,
      settlementId: settlement.id,
      direction: payload.direction,
      amountMinor: BigInt(payload.amountMinor),
      currency: payload.currency,
      method: payload.method,
      reference: payload.reference ?? null,
      paidOn: payload.paidOn,
      countsOn: await countsOn(tx, ctx, payload.paidOn, today),
      note: payload.note ?? null,
      reversesPaymentId: null,
      reversalReasonCode: null,
      reversalReasonText: null,
    });
    return { recordId: payload.paymentId, rowVersion: 1, recordStatus: "RECORDED", warnings: [] };
  },
});

async function findPayment(tx: Tx, ctx: CommandContext, paymentId: string) {
  const [payment] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.workspaceId, ctx.workspaceId), eq(payments.id, paymentId)));
  return payment;
}

/**
 * The same amount the other way, dated today: a mistake found next month does
 * not change last month's list of payments.
 */
registerCommand<ReversePaymentPayload>({
  name: "reverse-payment",
  version: 1,
  module: "FINANCE",
  allowedRoles: [...PAYMENT_CANCELLER_ROLES],
  payloadSchema: reversePaymentPayload,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const payment = await findPayment(tx, ctx, payload.originalPaymentId);
      return payment ? [payment.branchId] : [];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    const original = await findPayment(tx, ctx, payload.originalPaymentId);
    if (!original) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "payment",
        referenceId: payload.originalPaymentId,
      });
    }
    await lockSettlement(tx, original.settlementId);
    const settlement = await requireSettlement(tx, ctx, original.settlementId);
    if (settlement.concernedPrincipalId === ctx.principalId) {
      throw new CommandError(403, "PAYMENT_TO_SELF", { settlementId: settlement.id });
    }
    const [cancelled] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.workspaceId, ctx.workspaceId), eq(payments.reversesPaymentId, original.id)));
    if (original.reversesPaymentId !== null || cancelled) {
      throw new CommandError(409, "PAYMENT_ALREADY_CANCELLED", { originalPaymentId: original.id });
    }

    const today = await businessDate(tx, ctx);
    await insertPayment(tx, ctx, envelope, "payment.cancelled", {
      id: payload.reversalPaymentId,
      branchId: original.branchId,
      settlementId: original.settlementId,
      direction: original.direction,
      amountMinor: -original.amountMinor,
      currency: original.currency,
      method: original.method,
      reference: original.reference,
      paidOn: today,
      countsOn: today,
      note: null,
      reversesPaymentId: original.id,
      reversalReasonCode: payload.reasonCode,
      reversalReasonText: payload.reasonText ?? null,
    });
    return { recordId: payload.reversalPaymentId, rowVersion: 1, recordStatus: "RECORDED", warnings: [] };
  },
});
