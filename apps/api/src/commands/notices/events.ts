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
  DOCUMENT_EXPIRING: "add-or-renew-document",
  DOCUMENT_LAST_DAY: "add-or-renew-document",
  RECEIPT_MISSING: "attach-evidence",
};

/**
 * Written by the daily check, not by a command (ADR-0023). Each stands until
 * its own cause ends, whatever else happens to the record: an approval does
 * not bring a receipt.
 */
export const TIME_NOTICES = ["DOCUMENT_EXPIRING", "DOCUMENT_LAST_DAY", "RECEIPT_MISSING"] as const satisfies
  readonly NotificationEvent[];
export type TimeNotice = (typeof TIME_NOTICES)[number];

export const ALL_NOTICES = Object.keys(NOTICE_COMMANDS) as NotificationEvent[];
export const COMMAND_NOTICES = ALL_NOTICES.filter((event) => !TIME_NOTICES.some((timed) => timed === event));

/** Whether the notice asks its reader to decide, rather than answering them. */
export function asksForDecision(event: NotificationEvent): boolean {
  return event.endsWith("_WAITING");
}
