import { and, desc, eq } from "drizzle-orm";
import { purchaseOrderRevisions, purchaseOrders } from "../../db/schema.js";
import { decidersOf, makerOf } from "./recipients.js";
import { registerNoticeRules, SETTLES, type NoticeContext, type NoticeRule } from "./registry.js";

async function orderOf({ tx, ctx, event }: NoticeContext) {
  const [row] = await tx
    .select({
      number: purchaseOrders.orderNumber,
      branchId: purchaseOrders.branchId,
      supplierName: purchaseOrderRevisions.supplierName,
      totalMinor: purchaseOrderRevisions.totalMinor,
      submittedBy: purchaseOrderRevisions.submittedByPrincipalId,
      rejectedReason: purchaseOrderRevisions.rejectedReason,
    })
    .from(purchaseOrders)
    .innerJoin(
      purchaseOrderRevisions,
      and(
        eq(purchaseOrderRevisions.workspaceId, purchaseOrders.workspaceId),
        eq(purchaseOrderRevisions.orderId, purchaseOrders.id),
      ),
    )
    .where(and(eq(purchaseOrders.workspaceId, ctx.workspaceId), eq(purchaseOrders.id, event.entityId)))
    .orderBy(desc(purchaseOrderRevisions.revisionNo))
    .limit(1);
  if (row === undefined) throw new Error("purchase order of its own audit event not found");
  const { number, supplierName, totalMinor, ...rest } = row;
  // One currency across the app until a customer needs a second (currencyCode).
  return { ...rest, facts: { number, supplierName, amountMinor: Number(totalMinor), currency: "XAF" } };
}

const orderWaits: NoticeRule = {
  async draft(notice) {
    const order = await orderOf(notice);
    return {
      event: "PURCHASE_ORDER_WAITING",
      branchId: order.branchId,
      facts: order.facts,
      recipients: await decidersOf(notice, {
        command: "approve-purchase-order",
        branchId: order.branchId,
        makerId: order.submittedBy,
      }),
    };
  },
};

const orderRefused: NoticeRule = {
  async draft(notice) {
    const order = await orderOf(notice);
    return {
      event: "PURCHASE_ORDER_REFUSED",
      branchId: order.branchId,
      facts: { ...order.facts, reason: order.rejectedReason },
      recipients: await makerOf(notice, order.submittedBy, order.branchId),
    };
  },
};

registerNoticeRules("purchase_order", {
  "purchase_order.submitted": orderWaits,
  "purchase_order.resubmitted": orderWaits,
  "purchase_order.approved": SETTLES,
  "purchase_order.self_approved": SETTLES,
  "purchase_order.rejected": orderRefused,
  "purchase_order.cancelled": SETTLES,
});
