import {
  receivePurchaseOrderPayload,
  type CommandWarningCode,
  type PurchaseRefusalReason,
  type ReceivePurchaseOrderPayload,
} from "@routiq/contracts";
import { receiveStock, type StockBucket } from "@routiq/domain";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  inventoryItems,
  purchaseOrderLines,
  purchaseReceiptLines,
  purchaseReceiptRefusals,
  purchaseReceipts,
  stockMovements,
} from "../db/schema.js";
import { isModuleEnabled } from "../modules/registry.js";
import { writeAllocationEntry } from "./allocation-entry.js";
import {
  appendAuditEvent,
  CommandError,
  registerCommand,
  type CommandDefinition,
  type CommandOutcomeChild,
} from "./dispatcher.js";
import { nextStockMovementNumber } from "./numbering.js";
import { acceptedByLine, bumpOrder, lockPurchaseOrder, orderBranch, orderNotFound } from "./purchase-orders.js";
import {
  bucketOf,
  bucketState,
  lockBucket,
  movementState,
  postValueCorrection,
  saveBucket,
  STOCK_PURCHASE_CATEGORY,
  valuate,
  writeValueCorrection,
} from "./stock-receipts.js";

/** What suppliers delivered on an order and have not invoiced yet (ADR-0017). */
export const STOCK_RECEIVED_NOT_INVOICED_CATEGORY = "STOCK_RECEIVED_NOT_INVOICED";

type OrderLine = typeof purchaseOrderLines.$inferSelect;

interface Refusal {
  lineKey: string | null;
  itemId: string;
  quantity: number;
  reason: PurchaseRefusalReason;
}

/**
 * `receive-purchase-order.v1` (docs/specs/stock-management.md). One delivery
 * against an approved order: the goods found in order go into the order's
 * store at the approved prices, one RECEIPT movement per line, and Money gets
 * one allocation entry for the whole delivery, from "received, not invoiced"
 * to the store. It is no expense: the supplier's invoice will be.
 *
 * The delivery happened, so it is not version-checked and never refused for
 * what the order became since. What the order no longer expects stays on the
 * receipt as `OVER_ORDER`, with a warning, and is not in the store: a second
 * person recording the same delivery adds nothing.
 */
const receivePurchaseOrderCommand: CommandDefinition<ReceivePurchaseOrderPayload> = {
  name: "receive-purchase-order",
  version: 1,
  module: "PURCHASING",
  allowedRoles: ["DIRECTOR", "ADMIN", "TECHNICIAN"],
  payloadSchema: receivePurchaseOrderPayload,
  branchAuthorization: orderBranch,

  async execute(tx, ctx, envelope, payload) {
    if (!(await isModuleEnabled(tx, ctx.workspaceId, "FINANCE"))) {
      throw new CommandError(403, "MODULE_DISABLED", { module: "FINANCE" });
    }
    // Locked for the transaction, so two deliveries of one order queue here
    // and the second counts what the first accepted.
    const found = await lockPurchaseOrder(tx, ctx, payload.orderId);
    if (found === undefined) throw orderNotFound(payload.orderId);
    const { order, branchCode, latest } = found;
    if (latest.state !== "APPROVED") {
      throw new CommandError(409, "INVALID_STATE_TRANSITION", {
        from: order.cancelledAt === null ? latest.state : "CANCELLED",
        to: "RECEIVED",
      });
    }

    const orderLines = await tx
      .select()
      .from(purchaseOrderLines)
      .where(and(eq(purchaseOrderLines.workspaceId, ctx.workspaceId), eq(purchaseOrderLines.revisionId, latest.id)))
      .orderBy(asc(purchaseOrderLines.lineNo));
    const byKey = new Map(orderLines.map((line) => [line.lineKey, line]));
    const orderLine = (lineKey: string): OrderLine => {
      const line = byKey.get(lineKey);
      if (line === undefined) {
        throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "purchase_order_line", referenceId: lineKey });
      }
      return line;
    };

    const refusals: Refusal[] = payload.refusals.map((refusal) =>
      refusal.lineKey === undefined
        ? { lineKey: null, itemId: refusal.itemId!, quantity: refusal.quantity, reason: refusal.reason }
        : {
            lineKey: refusal.lineKey,
            itemId: orderLine(refusal.lineKey).itemId,
            quantity: refusal.quantity,
            reason: refusal.reason,
          },
    );
    const itemIds = [...new Set([...orderLines.map((line) => line.itemId), ...refusals.map((refusal) => refusal.itemId)])];
    const items = await tx
      .select({ id: inventoryItems.id })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.workspaceId, ctx.workspaceId), inArray(inventoryItems.id, itemIds)));
    const knownItems = new Set(items.map((item) => item.id));
    const unknownItem = itemIds.find((id) => !knownItems.has(id));
    if (unknownItem !== undefined) {
      throw new CommandError(422, "REFERENCE_NOT_FOUND", { referenceType: "inventory_item", referenceId: unknownItem });
    }

    const warnings = new Set<CommandWarningCode>();
    const alreadyAccepted = await acceptedByLine(tx, ctx, order.id);
    const accepted: { line: OrderLine; movementId: string; quantity: number; valueMinor: bigint }[] = [];
    for (const delivered of payload.lines) {
      const line = orderLine(delivered.lineKey);
      const expected =
        order.cancelledAt === null ? Math.max(0, line.quantity - (alreadyAccepted.get(line.lineKey) ?? 0)) : 0;
      const quantity = Math.min(delivered.quantity, expected);
      if (quantity > 0) {
        accepted.push({
          line,
          movementId: delivered.movementId,
          quantity,
          valueMinor: BigInt(quantity) * line.unitPriceMinor,
        });
      }
      if (delivered.quantity > quantity) {
        refusals.push({
          lineKey: line.lineKey,
          itemId: line.itemId,
          quantity: delivered.quantity - quantity,
          reason: "OVER_ORDER",
        });
        warnings.add("PURCHASE_RECEIPT_OVER_ORDER");
      }
    }

    // Every bucket is locked here, in item order and before any number is
    // drawn, as an issue or a count does: two deliveries of the same items, or
    // a delivery and an issue, never each hold what the other waits for.
    accepted.sort((a, b) => (a.line.itemId < b.line.itemId ? -1 : a.line.itemId > b.line.itemId ? 1 : a.line.lineNo - b.line.lineNo));
    for (const itemId of new Set(accepted.map(({ line }) => line.itemId))) {
      await lockBucket(tx, ctx, envelope.commandId, itemId, order.storeId);
    }

    const totalMinor = accepted.reduce((sum, { valueMinor }) => sum + valueMinor, 0n);
    const children: CommandOutcomeChild[] = [];
    let entryId: string | null = null;
    if (totalMinor > 0n) {
      const entry = await writeAllocationEntry(tx, ctx, envelope, {
        entryId: payload.entryId,
        branch: { id: order.branchId, code: branchCode },
        economicDate: payload.economicDate,
        description: `BC-${String(order.orderNumber).padStart(4, "0")} · ${latest.supplierName}`,
        lines: [
          { categoryCode: STOCK_PURCHASE_CATEGORY, amountMinor: totalMinor },
          { categoryCode: STOCK_RECEIVED_NOT_INVOICED_CATEGORY, amountMinor: -totalMinor },
        ],
      });
      entryId = entry.entryId;
      for (const warning of entry.warnings) warnings.add(warning);
      children.push({ entityType: "financial_entry", id: entry.entryId, status: "POSTED", warnings: entry.warnings });
    }

    await tx.insert(purchaseReceipts).values({
      id: payload.receiptId,
      workspaceId: ctx.workspaceId,
      orderId: order.id,
      revisionId: latest.id,
      storeId: order.storeId,
      receivedByPrincipalId: ctx.principalId,
      economicDate: payload.economicDate,
      deliveryNoteNumber: payload.deliveryNoteNumber ?? null,
      allocationEntryId: entryId,
      createdByCommandId: envelope.commandId,
    });

    // Every correction is posted before the first movement takes a number. One
    // item may stand on several lines: each starts from what the last one left.
    const held = new Map<string, StockBucket>();
    const goods = [];
    for (const delivered of accepted) {
      const { itemId } = delivered.line;
      const before = held.get(itemId) ?? bucketOf(await lockBucket(tx, ctx, envelope.commandId, itemId, order.storeId));
      const arrival = valuate(() => receiveStock(before, BigInt(delivered.quantity), delivered.valueMinor));
      held.set(itemId, arrival.bucket);
      const correction = await postValueCorrection(
        tx,
        ctx,
        envelope,
        {
          itemId,
          locationId: order.storeId,
          economicDate: payload.economicDate,
          correctionMinor: arrival.correctionMinor,
        },
        { warnings, children },
      );
      goods.push({ ...delivered, next: arrival.bucket, correction });
    }

    for (const { line, movementId, quantity, valueMinor, next, correction } of goods) {
      const [receiptLine] = await tx
        .insert(purchaseReceiptLines)
        .values({
          workspaceId: ctx.workspaceId,
          receiptId: payload.receiptId,
          lineKey: line.lineKey,
          acceptedQty: quantity,
          createdByCommandId: envelope.commandId,
        })
        .returning({ id: purchaseReceiptLines.id });
      if (!receiptLine) throw new Error("purchase_receipt_lines insert returned no row");

      // Read again: another line of this delivery may have changed it.
      const bucketRow = await lockBucket(tx, ctx, envelope.commandId, line.itemId, order.storeId);
      const bucketVersion = await saveBucket(tx, ctx, bucketRow, next);
      const [movement] = await tx
        .insert(stockMovements)
        .values({
          id: movementId,
          workspaceId: ctx.workspaceId,
          movementNumber: await nextStockMovementNumber(tx, ctx),
          kind: "RECEIPT",
          itemId: line.itemId,
          locationId: order.storeId,
          quantity,
          valueMinor,
          currency: "XAF",
          economicDate: payload.economicDate,
          flags: [],
          financialEntryId: entryId,
          partyId: latest.partyId,
          supplierName: latest.supplierName,
          purchaseReceiptLineId: receiptLine.id,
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
          unitPriceMinor: Number(line.unitPriceMinor),
          bucket: bucketState(next, bucketVersion),
        },
        changedFields: ["kind", "quantity", "valueMinor", "bucket"],
      });
      await writeValueCorrection(tx, ctx, envelope, correction, { causedByMovementId: movement.id });
    }
    if (refusals.length > 0) {
      await tx.insert(purchaseReceiptRefusals).values(
        refusals.map((refusal, index) => ({
          ...refusal,
          workspaceId: ctx.workspaceId,
          receiptId: payload.receiptId,
          lineNo: index + 1,
          createdByCommandId: envelope.commandId,
        })),
      );
    }

    const rowVersion = await bumpOrder(tx, ctx, order);
    await appendAuditEvent(tx, ctx, envelope, {
      eventType: "purchase_order.received",
      entityType: "purchase_order",
      entityId: order.id,
      afterState: {
        receiptId: payload.receiptId,
        economicDate: payload.economicDate,
        deliveryNoteNumber: payload.deliveryNoteNumber ?? null,
        allocationEntryId: entryId,
        accepted: accepted.map(({ line, movementId, quantity, valueMinor }) => ({
          lineKey: line.lineKey,
          movementId,
          quantity,
          valueMinor: Number(valueMinor),
        })),
        refused: refusals,
        rowVersion,
      },
      changedFields: ["receipts", "rowVersion"],
    });

    return { recordId: payload.receiptId, rowVersion, recordStatus: "RECEIVED", warnings: [...warnings], children };
  },
};

registerCommand(receivePurchaseOrderCommand);
