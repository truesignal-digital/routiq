import {
  financialEntryPayload,
  recordExpensePayload,
  recordExpenseV2Payload,
  recordExpenseV3Payload,
  type ExpenseSettlementInput,
} from "@routiq/contracts";
import type { z } from "zod";
import {
  assetBranchIds,
  branchIdsByCode,
} from "./branch-authorization.js";
import { canBookWorkOrderCost, type Role } from "@routiq/contracts";
import {
  CommandError,
  registerCommand,
  resolveCommand,
  type CommandContext,
  type CommandDefinition,
  type Tx,
} from "./dispatcher.js";
import {
  exceedsTank,
  namesCompletedWorkOrder,
  writeFinancialEntry,
  type FinancialEntryWriteRequest,
} from "./financial-entry-writer.js";
import { recordSettlement } from "./settlements.js";
import { requireActiveSupplier } from "./suppliers.js";

type FinancialEntryPayload = z.infer<typeof financialEntryPayload>;
type RecordExpensePayload = z.infer<typeof recordExpensePayload>;
type RecordExpenseV3Payload = z.infer<typeof recordExpenseV3Payload>;
type RecordExpenseV2Payload = z.infer<typeof recordExpenseV2Payload>;

/** The payee as the writer stores it: a supplier from the list, or typed text. */
interface Payee {
  partyId?: string;
  counterpartyName?: string;
}

interface FinancialEntryCommandConfig {
  name: string;
  direction: FinancialEntryWriteRequest["direction"];
  categoryKind: FinancialEntryWriteRequest["categoryKind"];
  categoryRefType: FinancialEntryWriteRequest["categoryRefType"];
  allowedRoles: readonly Role[];
}

/**
 * The workshop records what a repair cost, and nothing else: a TECHNICIAN
 * member's expense is accepted only when every line is attributed to a work
 * order, which the writer then holds to an open or completed order and
 * branch scope.
 * Parts and labour are not the other roles' to book (`canBookWorkOrderCost`),
 * so no line of a DRIVER, FINANCE or CASHIER member may name a work order.
 */
export function requireWorkOrderAttribution(
  role: Role,
  payload: Pick<FinancialEntryPayload, "postings">,
  command: string,
): void {
  if (
    !canBookWorkOrderCost(role) &&
    payload.postings.some((posting) => posting.workOrderId !== undefined)
  ) {
    throw new CommandError(403, "ROLE_FORBIDDEN", {
      command,
      reason: "WORK_ORDER_COST_FORBIDDEN",
    });
  }
  if (role !== "TECHNICIAN") return;
  if (payload.postings.some((posting) => posting.workOrderId === undefined)) {
    throw new CommandError(403, "ROLE_FORBIDDEN", {
      command,
      reason: "WORK_ORDER_REQUIRED",
    });
  }
}

/**
 * A write under record-expense's or record-revenue's rules (a pending-entry
 * edit, each money line of a sheet) passes that command's role gate too, read from its registration so the roles live in one
 * place: a driver records expenses, never revenue (#532), and so may not edit
 * a pending revenue entry either (#572).
 */
export function requireRecordRole(
  role: Role,
  recordCommand: "record-expense" | "record-revenue",
): void {
  const definition = resolveCommand(recordCommand, 1);
  if (!("allowedRoles" in definition) || !definition.allowedRoles.includes(role)) {
    throw new CommandError(403, "ROLE_FORBIDDEN", { command: recordCommand });
  }
}

/**
 * record-expense v2's supplier (`requireActiveSupplier`, ADR-0016). The entry
 * stores the id and the supplier's name at this moment as `counterparty_name`,
 * so every screen and export reading the text keeps working. A
 * `counterpartyName` sent beside `supplierId` gives way to the supplier's name:
 * the entry names one payee.
 */
async function resolvePayee(
  tx: Tx,
  ctx: CommandContext,
  payload: { supplierId?: string | undefined; counterpartyName?: string | undefined },
): Promise<Payee> {
  if (payload.supplierId === undefined) {
    return payload.counterpartyName === undefined ? {} : { counterpartyName: payload.counterpartyName };
  }
  const supplier = await requireActiveSupplier(tx, ctx, payload.supplierId);
  return { partyId: supplier.id, counterpartyName: supplier.displayName };
}

/**
 * "Who paid?" is asked about a repair only (ADR-0019), and its answer names the
 * payee of a bill not paid yet: an entry naming another one would say two things.
 */
function assertSettlementFits(
  payload: FinancialEntryPayload & { supplierId?: string | undefined },
  answer: ExpenseSettlementInput,
): void {
  const refuse = (path: string[]) => {
    throw new CommandError(422, "VALIDATION_FAILED", { issues: [{ code: "custom", path }] });
  };
  if (payload.postings.some((posting) => posting.workOrderId === undefined)) refuse(["settlement"]);
  if (answer.paidBy !== "NOT_PAID") return;
  if (payload.supplierId !== undefined && payload.supplierId !== answer.supplierId) {
    refuse(["settlement", "supplierId"]);
  }
  if (payload.counterpartyName !== undefined && payload.counterpartyName !== answer.payeeName) {
    refuse(["settlement", "payeeName"]);
  }
}

function financialEntryCommand<
  P extends FinancialEntryPayload & {
    supplierId?: string | undefined;
    litres?: number | undefined;
    settlement?: ExpenseSettlementInput | undefined;
  },
>(
  config: FinancialEntryCommandConfig & {
    version: 1 | 2 | 3 | 4;
    payloadSchema: CommandDefinition<P>["payloadSchema"];
  },
): CommandDefinition<P> {
  return {
    name: config.name,
    version: config.version,
    module: "FINANCE",
    allowedRoles: config.allowedRoles,
    payloadSchema: config.payloadSchema,
    approvalMode: "SUBMIT",
    branchAuthorization: {
      kind: "branches",
      async resolve(tx, ctx, payload) {
        const postingAssetIds = payload.postings.flatMap((posting) =>
          posting.assetId === undefined ? [] : [posting.assetId],
        );
        const [entryBranchIds, postingBranchIds] = await Promise.all([
          branchIdsByCode(tx, ctx, [payload.branchCode]),
          assetBranchIds(tx, ctx, postingAssetIds),
        ]);
        return [...new Set([...entryBranchIds, ...postingBranchIds])];
      },
    },

    async approvalContext(tx, ctx, payload) {
      return {
        branchCode: payload.branchCode,
        categoryCode: payload.categoryCode,
        amountMinor: payload.amountMinor,
        // A repair invoice after the close (#82) and litres above the tank
        // size (#766) always wait for review.
        requiresReview:
          (await namesCompletedWorkOrder(tx, ctx, payload.postings)) ||
          (await exceedsTank(tx, ctx, payload)),
      };
    },

    async execute(tx, ctx, envelope, payload, approval) {
      requireWorkOrderAttribution(ctx.role, payload, config.name);
      const {
        supplierId: _supplierId,
        counterpartyName: _counterpartyName,
        settlement: answer,
        ...facts
      } = payload;
      if (answer !== undefined) assertSettlementFits(payload, answer);
      const [branchId] = answer === undefined ? [] : await branchIdsByCode(tx, ctx, [payload.branchCode]);
      const settlement =
        answer === undefined || branchId === undefined
          ? undefined
          : await recordSettlement(tx, ctx, envelope, answer, { branchId, currency: payload.currency });
      const request: FinancialEntryWriteRequest = {
        direction: config.direction,
        categoryKind: config.categoryKind,
        categoryRefType: config.categoryRefType,
        ...facts,
        ...(await resolvePayee(tx, ctx, payload)),
        ...settlement?.entry,
      };
      const { status, warnings } = await writeFinancialEntry(
        tx,
        ctx,
        envelope,
        request,
        approval,
      );

      return {
        recordId: payload.entryId,
        rowVersion: 1,
        recordStatus: status,
        warnings: [...(settlement?.warnings ?? []), ...warnings],
      };
    },
  };
}

const RECORD_EXPENSE = {
  name: "record-expense",
  direction: "EXPENSE",
  categoryKind: "EXPENSE_CATEGORY",
  categoryRefType: "expenseCategory",
  allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"],
} as const satisfies FinancialEntryCommandConfig;

// v4 (#891): a repair's bill may say who paid it.
registerCommand(
  financialEntryCommand<RecordExpensePayload>({
    ...RECORD_EXPENSE,
    version: 4,
    payloadSchema: recordExpensePayload,
  }),
);
// v3 (#766), frozen: a fuel expense may say its litres.
registerCommand(
  financialEntryCommand<RecordExpenseV3Payload>({
    ...RECORD_EXPENSE,
    version: 3,
    payloadSchema: recordExpenseV3Payload,
  }),
);
// v2 (#754), frozen: the payee may be a supplier from the list, no litres.
registerCommand(
  financialEntryCommand<RecordExpenseV2Payload>({
    ...RECORD_EXPENSE,
    version: 2,
    payloadSchema: recordExpenseV2Payload,
  }),
);
// v1, frozen: free-text payee only. Kept for queued envelopes and older clients.
registerCommand(
  financialEntryCommand<FinancialEntryPayload>({
    ...RECORD_EXPENSE,
    version: 1,
    payloadSchema: financialEntryPayload,
  }),
);
registerCommand(
  financialEntryCommand<FinancialEntryPayload>({
    version: 1,
    payloadSchema: financialEntryPayload,
    name: "record-revenue",
    direction: "REVENUE",
    categoryKind: "REVENUE_CATEGORY",
    categoryRefType: "revenueCategory",
    allowedRoles: ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER"],
  }),
);
