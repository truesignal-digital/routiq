import {
  receiptTotalMinor,
  receiveStockPayload,
  receiveStockPayloadV2,
  reverseStockReceiptPayload,
  type CommandEnvelope,
  type CommandWarningCode,
  type ReceiveStockPayload,
  type ReceiveStockPayloadV2,
  type ReverseStockReceiptPayload,
  type StockMovementFlag,
} from "@routiq/contracts";
import {
  receiveStock,
  reverseStockReceipt,
  type StockBucket,
} from "@routiq/domain";
import { and, eq } from "drizzle-orm";
import {
  branches,
  financialEntries,
  inventoryItems,
  purchaseReceiptLines,
  purchaseReceipts,
  stockBuckets,
  stockLocations,
  stockMovements,
} from "../db/schema.js";
import { isModuleEnabled } from "../modules/registry.js";
import { writeAllocationEntry } from "./allocation-entry.js";
import { evaluateApproval } from "./approvals.js";
import { branchIdsByCode, resolveTargetBranch } from "./branch-authorization.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandContext,
  type CommandDefinition,
  type CommandOutcomeChild,
  type Tx,
} from "./dispatcher.js";
import { writeFinancialEntry } from "./financial-entry-writer.js";
import { nextStockMovementNumber } from "./numbering.js";
import { reverseFinancialEntry } from "./reverse-entry.js";
import { ensureDefaultStockLocation } from "./stock-locations.js";
import { requireActiveSupplier } from "./suppliers.js";

/** The expense category of every receipt's invoice (docs/specs/stock.md). */
export const STOCK_PURCHASE_CATEGORY = "STOCK_PURCHASE";

/** Where a change of the store's value that no money paid for lands: a count's difference, a value correction. */
export const STOCK_ADJUSTMENT_CATEGORY = "STOCK_ADJUSTMENT";

/**
 * Runs the store's arithmetic (`@routiq/domain` stock-valuation). Its
 * RangeError is an input the ledger cannot take; the caller gets a stable code,
 * never the English message.
 */
export function valuate<T>(compute: () => T): T {
  try {
    return compute();
  } catch (error) {
    if (error instanceof RangeError) throw new CommandError(422, "STOCK_VALUATION_REFUSED");
    throw error;
  }
}

type BucketRow = typeof stockBuckets.$inferSelect;

/**
 * The part's bucket in this store, locked for the rest of the transaction.
 * The row is created empty first, so two commands on a part that never had
 * stock queue on the same row instead of both computing from nothing.
 */
export async function lockBucket(
  tx: Tx,
  ctx: CommandContext,
  commandId: string,
  itemId: string,
  locationId: string,
): Promise<BucketRow> {
  await tx
    .insert(stockBuckets)
    .values({ workspaceId: ctx.workspaceId, itemId, locationId, createdByCommandId: commandId })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(stockBuckets)
    .where(
      and(
        eq(stockBuckets.workspaceId, ctx.workspaceId),
        eq(stockBuckets.itemId, itemId),
        eq(stockBuckets.locationId, locationId),
      ),
    )
    .for("update")
    .limit(1);
  if (row === undefined) throw new Error("stock bucket neither inserted nor found");
  return row;
}

export function bucketOf(row: BucketRow): StockBucket {
  return {
    qtyOnHand: row.qtyOnHand,
    totalValueMinor: row.totalValueMinor,
    lastUnitCostMinor: row.lastUnitCostMinor,
  };
}

/** Writes the cache of the movements just inserted, in the same transaction. */
export async function saveBucket(tx: Tx, ctx: CommandContext, row: BucketRow, next: StockBucket): Promise<number> {
  const rowVersion = row.rowVersion + 1;
  await tx
    .update(stockBuckets)
    .set({
      qtyOnHand: next.qtyOnHand,
      totalValueMinor: next.totalValueMinor,
      lastUnitCostMinor: next.lastUnitCostMinor,
      rowVersion,
    })
    .where(
      and(
        eq(stockBuckets.workspaceId, ctx.workspaceId),
        eq(stockBuckets.itemId, row.itemId),
        eq(stockBuckets.locationId, row.locationId),
      ),
    );
  return rowVersion;
}

export function bucketState(bucket: StockBucket, rowVersion: number): Record<string, unknown> {
  return {
    qtyOnHand: Number(bucket.qtyOnHand),
    totalValueMinor: Number(bucket.totalValueMinor),
    lastUnitCostMinor: Number(bucket.lastUnitCostMinor),
    rowVersion,
  };
}

type MovementRow = typeof stockMovements.$inferSelect;

export function movementState(row: MovementRow): Record<string, unknown> {
  return {
    id: row.id,
    movementNumber: row.movementNumber,
    kind: row.kind,
    itemId: row.itemId,
    locationId: row.locationId,
    quantity: row.quantity,
    valueMinor: Number(row.valueMinor),
    currency: row.currency,
    economicDate: row.economicDate,
    flags: row.flags,
    reversesMovementId: row.reversesMovementId,
    financialEntryId: row.financialEntryId,
    partyId: row.partyId,
    supplierName: row.supplierName,
    purchaseReceiptLineId: row.purchaseReceiptLineId,
    transferOrderLineId: row.transferOrderLineId,
    warrantyStartDate: row.warrantyStartDate,
    warrantyEndDate: row.warrantyEndDate,
    warrantyKmLimit: row.warrantyKmLimit,
    reasonCode: row.reasonCode,
    reasonText: row.reasonText,
    createdByCommandId: row.createdByCommandId,
  };
}

interface ValueCorrectionRequest {
  itemId: string;
  locationId: string;
  economicDate: string;
  /** What the store's arithmetic asks to post beside a movement; 0 posts nothing. */
  correctionMinor: bigint;
}

export interface PostedValueCorrection extends ValueCorrectionRequest {
  entryId: string;
}

/**
 * The Money side of a value correction (docs/specs/stock.md, "Arithmetic of a
 * store below zero"), as an approved count posts its difference. It comes before any
 * movement takes a number: a command that held the movement counter while it
 * waited for the branch's entry counter could block one doing the opposite.
 */
export async function postValueCorrection(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  request: ValueCorrectionRequest,
  outcome: { warnings: Set<CommandWarningCode>; children: CommandOutcomeChild[] },
): Promise<PostedValueCorrection | null> {
  if (request.correctionMinor === 0n) return null;
  if (!(await isModuleEnabled(tx, ctx.workspaceId, "FINANCE"))) {
    throw new CommandError(403, "MODULE_DISABLED", { module: "FINANCE" });
  }
  const [store] = await tx
    .select({ branchId: branches.id, branchCode: branches.code, itemName: inventoryItems.name })
    .from(stockLocations)
    .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
    .innerJoin(
      inventoryItems,
      and(eq(inventoryItems.workspaceId, stockLocations.workspaceId), eq(inventoryItems.id, request.itemId)),
    )
    .where(and(eq(stockLocations.workspaceId, ctx.workspaceId), eq(stockLocations.id, request.locationId)))
    .limit(1);
  if (store === undefined) throw new Error("a value correction needs its store and its item");
  const entry = await writeAllocationEntry(tx, ctx, envelope, {
    entryId: crypto.randomUUID(),
    branch: { id: store.branchId, code: store.branchCode },
    economicDate: request.economicDate,
    description: store.itemName,
    lines: [
      { categoryCode: STOCK_ADJUSTMENT_CATEGORY, amountMinor: -request.correctionMinor },
      { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: request.correctionMinor },
    ],
  });
  for (const warning of entry.warnings) outcome.warnings.add(warning);
  outcome.children.push({ entityType: "financial_entry", id: entry.entryId, status: "POSTED", warnings: entry.warnings });
  return { ...request, entryId: entry.entryId };
}

/** The correction's own movement: no unit, only value. The audit event names what made it necessary. */
export async function writeValueCorrection(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  correction: PostedValueCorrection | null,
  cause: { causedByMovementId: string } | { countId: string },
): Promise<string | null> {
  if (correction === null) return null;
  const [movement] = await tx
    .insert(stockMovements)
    .values({
      id: crypto.randomUUID(),
      workspaceId: ctx.workspaceId,
      movementNumber: await nextStockMovementNumber(tx, ctx),
      kind: "ADJUSTMENT",
      itemId: correction.itemId,
      locationId: correction.locationId,
      quantity: 0,
      valueMinor: correction.correctionMinor,
      currency: "XAF",
      economicDate: correction.economicDate,
      flags: [],
      financialEntryId: correction.entryId,
      reasonCode: "VALUE_CORRECTION",
      createdByCommandId: envelope.commandId,
    })
    .returning();
  if (!movement) throw new Error("stock_movements insert returned no row");
  await appendAuditEvent(tx, ctx, envelope, {
    eventType: "stock_movement.adjusted",
    entityType: "stock_movement",
    entityId: movement.id,
    afterState: { ...movementState(movement), ...cause },
    changedFields: ["kind", "quantity", "valueMinor", "reasonCode"],
  });
  return movement.id;
}

/** Who the parts came from: a supplier from the list (v2), or the name as typed (v1). */
interface ReceiptSupplier {
  partyId: string | null;
  supplierName: string;
}

/**
 * `receive-stock` (docs/specs/stock.md, #757), one handler for its versions,
 * which differ only in how the receipt names its supplier. Parts that arrived at the
 * branch's store: the RECEIPT movement at quantity × unit price, the bucket,
 * and the supplier invoice as an EXPENSE entry in Money. The stock is in the
 * store either way (a part that arrived has arrived, §6); the invoice follows
 * record-expense's own approval rules, so above the band it waits in Money's
 * queue like any expense. All of it commits or none of it does.
 */
function receiveStockCommand<P extends Omit<ReceiveStockPayload, "supplierName">>(config: {
  version: 1 | 2;
  payloadSchema: CommandDefinition<P>["payloadSchema"];
  supplier: (tx: Tx, ctx: CommandContext, payload: P) => ReceiptSupplier | Promise<ReceiptSupplier>;
}): CommandDefinition<P> {
  return {
    name: "receive-stock",
    version: config.version,
    module: "INVENTORY",
    allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
    payloadSchema: config.payloadSchema,
    branchAuthorization: {
      kind: "branches",
      resolve: (tx, ctx, payload) => branchIdsByCode(tx, ctx, [payload.branchCode]),
    },

    async execute(tx, ctx, envelope, payload) {
      // INVENTORY requires FINANCE (module-manifest.ts); a workspace whose books
      // were switched off has nowhere to put the invoice.
      if (!(await isModuleEnabled(tx, ctx.workspaceId, "FINANCE"))) {
        throw new CommandError(403, "MODULE_DISABLED", { module: "FINANCE" });
      }
      const [item] = await tx
        .select({ id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), eq(inventoryItems.id, payload.itemId)))
        .limit(1);
      if (item === undefined) {
        throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "inventory_item", referenceId: payload.itemId });
      }
      const { partyId, supplierName } = await config.supplier(tx, ctx, payload);

      const { branch } = await resolveTargetBranch(tx, ctx, envelope, payload.branchCode);
      const location = await ensureDefaultStockLocation(tx, ctx, envelope, branch.id);
      const totalMinor = receiptTotalMinor(payload);

      const bucketRow = await lockBucket(tx, ctx, envelope.commandId, item.id, location.id);
      const arrival = valuate(() => receiveStock(bucketOf(bucketRow), BigInt(payload.quantity), BigInt(totalMinor)));
      const warnings = new Set<CommandWarningCode>();
      const corrected: CommandOutcomeChild[] = [];
      // Before the invoice: one that waits for approval takes the branch's
      // number without its month, and a take-out holds the month while it
      // waits for that number.
      const correction = await postValueCorrection(
        tx,
        ctx,
        envelope,
        {
          itemId: item.id,
          locationId: location.id,
          economicDate: payload.economicDate,
          correctionMinor: arrival.correctionMinor,
        },
        { warnings, children: corrected },
      );
      // The invoice, judged by record-expense's rules for this category and
      // amount, as a work order's cost lines are: one set of thresholds per
      // expense, whichever form recorded it.
      const invoiceApproval = await evaluateApproval(tx, ctx, envelope, "record-expense", {
        branchId: branch.id,
        categoryCode: STOCK_PURCHASE_CATEGORY,
        amountMinor: totalMinor,
      });
      const invoice = await writeFinancialEntry(
        tx,
        ctx,
        envelope,
        {
          entryId: payload.entryId,
          direction: "EXPENSE",
          categoryKind: "EXPENSE_CATEGORY",
          categoryRefType: "expenseCategory",
          branchCode: branch.code,
          categoryCode: STOCK_PURCHASE_CATEGORY,
          economicDate: payload.economicDate,
          counterpartyName: supplierName,
          ...(partyId === null ? {} : { partyId }),
          // Money reads the entry without the receipt beside it: it names the
          // part and the quantity.
          description: `${item.name} × ${payload.quantity}`,
          amountMinor: totalMinor,
          currency: "XAF",
          paymentMethod: payload.paymentMethod,
          paymentReference: payload.paymentReference,
          estimateStatus: "ACTUAL",
          postings: [{ amountMinor: totalMinor, assetAttribution: "DIRECT" }],
        },
        invoiceApproval,
        "stock-receipt",
      );

      for (const warning of invoice.warnings) warnings.add(warning);
      const children: CommandOutcomeChild[] = [
        { entityType: "financial_entry", id: invoice.entryId, status: invoice.status, warnings: invoice.warnings },
        ...corrected,
      ];
      const bucketVersion = await saveBucket(tx, ctx, bucketRow, arrival.bucket);

      const [movement] = await tx
        .insert(stockMovements)
        .values({
          id: payload.movementId,
          workspaceId: ctx.workspaceId,
          movementNumber: await nextStockMovementNumber(tx, ctx),
          kind: "RECEIPT",
          itemId: item.id,
          locationId: location.id,
          quantity: payload.quantity,
          valueMinor: BigInt(totalMinor),
          currency: "XAF",
          economicDate: payload.economicDate,
          flags: [],
          financialEntryId: invoice.entryId,
          partyId,
          supplierName,
          warrantyStartDate: payload.warrantyStartDate ?? null,
          warrantyEndDate: payload.warrantyEndDate ?? null,
          warrantyKmLimit: payload.warrantyKmLimit ?? null,
          createdByCommandId: envelope.commandId,
        })
        .returning();
      if (!movement) throw new Error("stock_movements insert returned no row");

      await appendAuditEvent(tx, ctx, envelope, {
        eventType: "stock_movement.received",
        entityType: "stock_movement",
        entityId: movement.id,
        afterState: {
          ...movementState(movement),
          unitPriceMinor: payload.unitPriceMinor,
          bucket: bucketState(arrival.bucket, bucketVersion),
        },
        changedFields: ["kind", "quantity", "valueMinor", "bucket"],
      });
      await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: movement.id });

      return {
        recordId: movement.id,
        rowVersion: 1,
        recordStatus: "RECEIVED",
        warnings: [...warnings],
        children,
      };
    },
  };
}

/** The receipt and the branch of its store, for the branch check and the handler. */
async function loadReceipt(tx: Tx, ctx: CommandContext, movementId: string) {
  const [row] = await tx
    .select({ movement: stockMovements, branchId: stockLocations.branchId })
    .from(stockMovements)
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)),
    )
    .where(and(eq(stockMovements.workspaceId, ctx.workspaceId), eq(stockMovements.id, movementId)))
    .limit(1);
  return row;
}

/**
 * `reverse-stock-receipt.v1` (docs/specs/stock.md). Takes a whole receipt back
 * out of its store at the receipt's own value (`reverseStockReceipt`), and its
 * posted invoice back out of Money through reverse-entry's own path, with the
 * same reason. At most once: the ledger's `stock_movements_reverses_uq` is
 * the backstop for two at the same time. Parts of the receipt may already have
 * been issued, so the balance may go below zero: flagged NEGATIVE_BALANCE,
 * with the warning an issue gives, never refused.
 *
 * An invoice still waiting for approval is refused (STOCK_RECEIPT_EXPENSE_PENDING):
 * deciding it is Money's, and approving it after the receipt is gone would
 * book an expense for parts the store gave back. An invoice already rejected
 * or cancelled in Money leaves nothing to reverse there.
 */
const reverseStockReceiptCommand: CommandDefinition<ReverseStockReceiptPayload> = {
  name: "reverse-stock-receipt",
  version: 1,
  module: "INVENTORY",
  allowedRoles: ["DIRECTOR", "ADMIN"],
  payloadSchema: reverseStockReceiptPayload,
  branchAuthorization: {
    kind: "branches",
    async resolve(tx, ctx, payload) {
      const receipt = await loadReceipt(tx, ctx, payload.receiptMovementId);
      return receipt === undefined ? [] : [receipt.branchId];
    },
  },

  async execute(tx, ctx, envelope, payload) {
    const found = await loadReceipt(tx, ctx, payload.receiptMovementId);
    if (found === undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", {
        referenceType: "stock_movement",
        referenceId: payload.receiptMovementId,
      });
    }
    const receipt = found.movement;
    if (receipt.kind !== "RECEIPT") {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", { kind: receipt.kind, to: "RECEIPT_REVERSAL" });
    }
    // Its entry is the whole delivery's, and the order counts these goods.
    if (receipt.purchaseReceiptLineId !== null) {
      const [delivery] = await tx
        .select({ orderId: purchaseReceipts.orderId })
        .from(purchaseReceiptLines)
        .innerJoin(
          purchaseReceipts,
          and(
            eq(purchaseReceipts.workspaceId, purchaseReceiptLines.workspaceId),
            eq(purchaseReceipts.id, purchaseReceiptLines.receiptId),
          ),
        )
        .where(
          and(
            eq(purchaseReceiptLines.workspaceId, ctx.workspaceId),
            eq(purchaseReceiptLines.id, receipt.purchaseReceiptLineId),
          ),
        )
        .limit(1);
      throw new CommandError(409, "STOCK_RECEIPT_FROM_ORDER", { orderId: delivery?.orderId });
    }

    // The bucket lock serialises every movement of this part in this store,
    // so the already-reversed check below cannot race another reversal.
    const bucketRow = await lockBucket(tx, ctx, envelope.commandId, receipt.itemId, receipt.locationId);
    const [already] = await tx
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(and(eq(stockMovements.workspaceId, ctx.workspaceId), eq(stockMovements.reversesMovementId, receipt.id)))
      .limit(1);
    if (already !== undefined) {
      throw new CommandError(409, "STOCK_RECEIPT_ALREADY_REVERSED", {
        receiptMovementId: receipt.id,
        reversalMovementId: already.id,
      });
    }

    const warnings = new Set<CommandWarningCode>();
    const children: CommandOutcomeChild[] = [];
    let reversalEntryId: string | null = null;
    if (receipt.financialEntryId !== null) {
      const [invoice] = await tx
        .select({ id: financialEntries.id, status: financialEntries.status })
        .from(financialEntries)
        .where(and(eq(financialEntries.workspaceId, ctx.workspaceId), eq(financialEntries.id, receipt.financialEntryId)))
        .limit(1);
      if (invoice?.status === "SUBMITTED") {
        throw new CommandError(409, "STOCK_RECEIPT_EXPENSE_PENDING", { entryId: invoice.id });
      }
      if (invoice?.status === "POSTED") {
        const reversed = await reverseFinancialEntry(tx, ctx, envelope, {
          reversalEntryId: payload.reversalEntryId,
          originalEntryId: invoice.id,
          reasonCode: payload.reasonCode,
          ...(payload.reasonText === undefined ? {} : { reasonText: payload.reasonText }),
        });
        reversalEntryId = payload.reversalEntryId;
        for (const warning of reversed.warnings) warnings.add(warning);
        children.push({
          entityType: "financial_entry",
          id: payload.reversalEntryId,
          status: reversed.recordStatus,
          warnings: [...reversed.warnings],
        });
      }
    }

    const reversal = valuate(() =>
      reverseStockReceipt(bucketOf(bucketRow), { qty: BigInt(receipt.quantity), costMinor: receipt.valueMinor }),
    );
    const bucketVersion = await saveBucket(tx, ctx, bucketRow, reversal.bucket);
    const flags: StockMovementFlag[] = reversal.negativeBalance ? ["NEGATIVE_BALANCE"] : [];
    if (reversal.negativeBalance) warnings.add("STOCK_NEGATIVE_BALANCE");
    const correction = await postValueCorrection(
      tx,
      ctx,
      envelope,
      {
        itemId: receipt.itemId,
        locationId: receipt.locationId,
        economicDate: receipt.economicDate,
        correctionMinor: reversal.correctionMinor,
      },
      { warnings, children },
    );

    const [movement] = await tx
      .insert(stockMovements)
      .values({
        id: payload.reversalMovementId,
        workspaceId: ctx.workspaceId,
        movementNumber: await nextStockMovementNumber(tx, ctx),
        kind: "RECEIPT_REVERSAL",
        itemId: receipt.itemId,
        locationId: receipt.locationId,
        quantity: Number(reversal.deltaQty),
        valueMinor: reversal.valueDeltaMinor,
        currency: receipt.currency,
        // The receipt's own date, as the reversal of its invoice keeps the
        // entry's date: the pair sums to zero on the day it happened.
        economicDate: receipt.economicDate,
        flags,
        reversesMovementId: receipt.id,
        financialEntryId: reversalEntryId,
        partyId: receipt.partyId,
        supplierName: receipt.supplierName,
        reasonCode: payload.reasonCode,
        reasonText: payload.reasonText ?? null,
        createdByCommandId: envelope.commandId,
      })
      .returning();
    if (!movement) throw new Error("stock_movements insert returned no row");

    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "stock_movement.receipt_reversed",
      entityType: "stock_movement",
      entityId: movement.id,
      afterState: { ...movementState(movement), bucket: bucketState(reversal.bucket, bucketVersion) },
      changedFields: ["kind", "quantity", "valueMinor", "reversesMovementId", "bucket"],
    });
    await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: movement.id });

    return {
      recordId: movement.id,
      rowVersion: 1,
      recordStatus: "REVERSED",
      warnings: [...warnings],
      children,
    };
  },
};

// v2 (#754): the supplier is picked from the list.
registerCommand(
  receiveStockCommand<ReceiveStockPayloadV2>({
    version: 2,
    payloadSchema: receiveStockPayloadV2,
    async supplier(tx, ctx, payload) {
      const supplier = await requireActiveSupplier(tx, ctx, payload.supplierId);
      return { partyId: supplier.id, supplierName: supplier.displayName };
    },
  }),
);
// v1, frozen: the supplier as typed text. Kept for queued envelopes and older clients.
registerCommand(
  receiveStockCommand<ReceiveStockPayload>({
    version: 1,
    payloadSchema: receiveStockPayload,
    supplier: (_tx, _ctx, payload) => ({ partyId: null, supplierName: payload.supplierName }),
  }),
);
registerCommand(reverseStockReceiptCommand);
