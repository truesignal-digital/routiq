import type { NotificationEvent } from "@routiq/contracts";

/**
 * The command each notice is about. Its module is the notice's module, and a
 * waiting notice asks its reader to run it, so a role that no longer may is no
 * longer asked.
 */
export const NOTICE_COMMANDS: Readonly<Record<NotificationEvent, string>> = {
  WORK_ORDER_WAITING: "approve-work-order",
  WORK_ORDER_REFUSED: "reject-work-order",
  REPAIR_WAITING: "approve-work-order-closure",
  REPAIR_REFUSED: "reject-work-order-completion",
  ENTRY_WAITING: "approve-entry",
  ENTRY_REFUSED: "reject-entry",
  PURCHASE_ORDER_WAITING: "approve-purchase-order",
  PURCHASE_ORDER_REFUSED: "reject-purchase-order",
  TRANSFER_WAITING: "approve-transfer-order",
  TRANSFER_REFUSED: "reject-transfer-order",
  COUNT_WAITING: "approve-stock-count",
  COUNT_REFUSED: "reject-stock-count",
};

/** Whether the notice asks its reader to decide, rather than answering them. */
export function asksForDecision(event: NotificationEvent): boolean {
  return event.endsWith("_WAITING");
}
