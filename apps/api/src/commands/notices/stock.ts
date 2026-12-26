import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { branches, inventoryItems, stockCounts, stockLocations, transferOrders } from "../../db/schema.js";
import { decidersOf, makerOf } from "./recipients.js";
import { registerNoticeRules, SETTLES, type NoticeContext, type NoticeRule } from "./registry.js";

const source = alias(branches, "source_branch");
const destination = alias(branches, "destination_branch");

async function transferOf({ tx, ctx, event }: NoticeContext) {
  const [row] = await tx
    .select({
      number: transferOrders.transferNumber,
      requestedBy: transferOrders.requesterPrincipalId,
      sourceBranchId: transferOrders.sourceBranchId,
      destinationBranchId: transferOrders.destinationBranchId,
      fromBranch: source.name,
      toBranch: destination.name,
      decisionNote: transferOrders.decisionNote,
    })
    .from(transferOrders)
    .innerJoin(source, and(eq(source.workspaceId, transferOrders.workspaceId), eq(source.id, transferOrders.sourceBranchId)))
    .innerJoin(
      destination,
      and(eq(destination.workspaceId, transferOrders.workspaceId), eq(destination.id, transferOrders.destinationBranchId)),
    )
    .where(and(eq(transferOrders.workspaceId, ctx.workspaceId), eq(transferOrders.id, event.entityId)));
  if (row === undefined) throw new Error("transfer of its own audit event not found");
  const { number, fromBranch, toBranch, ...rest } = row;
  return { ...rest, facts: { number, fromBranch, toBranch } };
}

const transferWaits: NoticeRule = {
  async draft(notice) {
    const transfer = await transferOf(notice);
    return {
      event: "TRANSFER_WAITING",
      branchId: transfer.sourceBranchId,
      facts: transfer.facts,
      recipients: await decidersOf(notice, {
        command: "approve-transfer-order",
        branchId: transfer.sourceBranchId,
        makerId: transfer.requestedBy,
      }),
    };
  },
};

const transferRefused: NoticeRule = {
  async draft(notice) {
    const transfer = await transferOf(notice);
    // Either end may ask for a transfer, so the requester covers at least one of the two branches.
    const atDestination = await makerOf(notice, transfer.requestedBy, transfer.destinationBranchId);
    const atSource = atDestination.length === 0;
    const branchId = atSource ? transfer.sourceBranchId : transfer.destinationBranchId;
    return {
      event: "TRANSFER_REFUSED",
      branchId,
      facts: { ...transfer.facts, reason: transfer.decisionNote },
      recipients: atSource ? await makerOf(notice, transfer.requestedBy, branchId) : atDestination,
    };
  },
};

registerNoticeRules("transfer_order", {
  "transfer_order.submitted": transferWaits,
  "transfer_order.approved": SETTLES,
  "transfer_order.rejected": transferRefused,
  "transfer_order.cancelled": SETTLES,
});

async function countOf({ tx, ctx, event }: NoticeContext) {
  const [row] = await tx
    .select({
      itemName: inventoryItems.name,
      branchId: stockLocations.branchId,
      branchName: branches.name,
      countedBy: stockCounts.countedByPrincipalId,
      countedByRole: stockCounts.countedByRole,
      rejectedReason: stockCounts.rejectedReason,
    })
    .from(stockCounts)
    .innerJoin(
      inventoryItems,
      and(eq(inventoryItems.workspaceId, stockCounts.workspaceId), eq(inventoryItems.id, stockCounts.itemId)),
    )
    .innerJoin(
      stockLocations,
      and(eq(stockLocations.workspaceId, stockCounts.workspaceId), eq(stockLocations.id, stockCounts.locationId)),
    )
    .innerJoin(
      branches,
      and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)),
    )
    .where(and(eq(stockCounts.workspaceId, ctx.workspaceId), eq(stockCounts.id, event.entityId)));
  if (row === undefined) throw new Error("count of its own audit event not found");
  const { itemName, branchName, ...rest } = row;
  return { ...rest, facts: { itemName, branchName } };
}

const countWaits: NoticeRule = {
  async draft(notice) {
    const count = await countOf(notice);
    return {
      event: "COUNT_WAITING",
      branchId: count.branchId,
      facts: count.facts,
      recipients: await decidersOf(notice, {
        command: "approve-stock-count",
        branchId: count.branchId,
        makerId: count.countedBy,
        // Direction decides an Administrateur's own count, never a Technicien's (docs/specs/stock.md).
        ...(count.countedByRole === "ADMIN" ? {} : { roles: ["ADMIN"] as const }),
      }),
    };
  },
};

const countRefused: NoticeRule = {
  async draft(notice) {
    const count = await countOf(notice);
    return {
      event: "COUNT_REFUSED",
      branchId: count.branchId,
      facts: { ...count.facts, reason: count.rejectedReason },
      recipients: await makerOf(notice, count.countedBy, count.branchId),
    };
  },
};

registerNoticeRules("stock_count", {
  "stock_count.submitted": countWaits,
  "stock_count.matched": SETTLES,
  "stock_count.approved": SETTLES,
  "stock_count.rejected": countRefused,
});
