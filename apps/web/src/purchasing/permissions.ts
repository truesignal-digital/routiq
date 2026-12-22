import type { PurchaseOrderListItem, Role } from "@routiq/contracts";

// role-config: who orders and who decides (docs/specs/stock-management.md).
// The server enforces every write; these only decide what to offer.

type Viewer = { role: Role; principalId: string } | undefined;
type Order = Pick<PurchaseOrderListItem, "status" | "submittedBy" | "requester" | "delivery">;

/** Asking for a purchase, and correcting a rejected one (submit-purchase-order). */
export function canOrder(role: Role | undefined): boolean {
  return role === "DIRECTOR" || role === "ADMIN" || role === "TECHNICIAN";
}

/** Approve or reject: an Administrateur or Direction, never whoever sent the version. */
export function canDecideOrder(me: Viewer, order: Order): boolean {
  if (me === undefined || order.status !== "WAITING_APPROVAL") return false;
  return (me.role === "ADMIN" || me.role === "DIRECTOR") && order.submittedBy.principalId !== me.principalId;
}

/** Direction alone may approve what they sent themselves; the history says so. */
export function canSelfApproveOrder(me: Viewer, order: Order): boolean {
  return (
    me?.role === "DIRECTOR" && order.status === "WAITING_APPROVAL" && order.submittedBy.principalId === me.principalId
  );
}

/** Receive a delivery (receive-purchase-order): whoever keeps the store, while the order still expects something. */
export function canReceiveOrder(me: Viewer, order: Order): boolean {
  return canOrder(me?.role) && order.status === "APPROVED" && order.delivery !== "COMPLETE";
}

/** Cancel: whoever asked for it, an Administrateur or Direction, until something is in the store. */
export function canCancelOrder(me: Viewer, order: Order): boolean {
  if (me === undefined || order.status === "CANCELLED") return false;
  if (order.delivery === "PARTIAL" || order.delivery === "COMPLETE") return false;
  if (me.role === "ADMIN" || me.role === "DIRECTOR") return true;
  return me.role === "TECHNICIAN" && order.requester.principalId === me.principalId;
}
