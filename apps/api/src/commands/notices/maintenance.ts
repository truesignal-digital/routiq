import { and, eq } from "drizzle-orm";
import { assets, workOrders } from "../../db/schema.js";
import { receiptActor } from "../makers.js";
import { lastActorForEvents, WORK_ORDER_COMPLETION_EVENTS } from "../work-order-lookup.js";
import { decidersOf, makerOf } from "./recipients.js";
import { registerNoticeRules, SETTLES, type NoticeContext, type NoticeRule } from "./registry.js";

async function workOrderOf({ tx, ctx, event }: NoticeContext) {
  const [row] = await tx
    .select({
      assetId: workOrders.assetId,
      assetCode: assets.assetCode,
      branchId: assets.branchId,
      number: workOrders.number,
      description: workOrders.description,
      expectedCostMinor: workOrders.expectedCostMinor,
      currency: workOrders.currency,
      rejectReason: workOrders.rejectReason,
      createdByCommandId: workOrders.createdByCommandId,
    })
    .from(workOrders)
    .innerJoin(assets, and(eq(assets.workspaceId, workOrders.workspaceId), eq(assets.id, workOrders.assetId)))
    .where(and(eq(workOrders.workspaceId, ctx.workspaceId), eq(workOrders.id, event.entityId)));
  if (row === undefined) throw new Error("work order of its own audit event not found");
  const { assetId, assetCode, number, description, ...rest } = row;
  return { ...rest, facts: { assetId, assetCode, number, description } };
}

/** Kept on the event and not read off the order: a new completion clears the column. */
function completionRejectReason(afterState: unknown): string | null {
  const reason = (afterState as { completionRejectReason?: unknown } | null)?.completionRejectReason;
  return typeof reason === "string" ? reason : null;
}

const orderWaits: NoticeRule = {
  async draft(notice) {
    const order = await workOrderOf(notice);
    return {
      event: "WORK_ORDER_WAITING",
      branchId: order.branchId,
      facts: {
        ...order.facts,
        amountMinor: order.expectedCostMinor === null ? null : Number(order.expectedCostMinor),
        currency: order.currency,
      },
      recipients: await decidersOf(notice, {
        command: "approve-work-order",
        branchId: order.branchId,
        makerId: await receiptActor(notice.tx, notice.ctx, order.createdByCommandId),
      }),
    };
  },
};

const orderRefused: NoticeRule = {
  async draft(notice) {
    const order = await workOrderOf(notice);
    return {
      event: "WORK_ORDER_REFUSED",
      branchId: order.branchId,
      facts: { ...order.facts, reason: order.rejectReason },
      recipients: await makerOf(
        notice,
        await receiptActor(notice.tx, notice.ctx, order.createdByCommandId),
        order.branchId,
      ),
    };
  },
};

function whoDeclaredItDone({ tx, ctx, event }: NoticeContext) {
  return lastActorForEvents(tx, ctx, event.entityId, WORK_ORDER_COMPLETION_EVENTS);
}

const repairWaits: NoticeRule = {
  async draft(notice) {
    const order = await workOrderOf(notice);
    return {
      event: "REPAIR_WAITING",
      branchId: order.branchId,
      facts: order.facts,
      recipients: await decidersOf(notice, {
        command: "approve-work-order-closure",
        branchId: order.branchId,
        makerId: await whoDeclaredItDone(notice),
      }),
    };
  },
};

const repairRefused: NoticeRule = {
  async draft(notice) {
    const order = await workOrderOf(notice);
    return {
      event: "REPAIR_REFUSED",
      branchId: order.branchId,
      facts: { ...order.facts, reason: completionRejectReason(notice.event.afterState) },
      recipients: await makerOf(notice, await whoDeclaredItDone(notice), order.branchId),
    };
  },
};

registerNoticeRules("work_order", {
  "work_order.submitted": orderWaits,
  "work_order.created": SETTLES,
  "work_order.approved": SETTLES,
  "work_order.rejected": orderRefused,
  "work_order.completion_submitted": repairWaits,
  "work_order.completed": SETTLES,
  "work_order.completion_approved": SETTLES,
  "work_order.completion_rejected": repairRefused,
  "work_order.cancelled": SETTLES,
});
