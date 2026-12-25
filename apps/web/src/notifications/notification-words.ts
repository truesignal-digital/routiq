import { canReadEntries, type NotificationItem, type Role } from "@routiq/contracts";
import type { TFunction } from "i18next";
import { formatDate, formatMoney, localizedLabel } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";

export interface NotificationTarget {
  to: string;
  search?: Record<string, string>;
}

const repair = (assetId: string, workOrderId: string): NotificationTarget => ({
  to: `/assets/${assetId}/maintenance`,
  search: { panel: `work_order:${workOrderId}` },
});

/** The record a notice opens; undefined when its reader has no page for it. */
export function notificationTarget(item: NotificationItem, role: Role | undefined): NotificationTarget | undefined {
  switch (item.event) {
    case "WORK_ORDER_WAITING":
    case "WORK_ORDER_REFUSED":
    case "REPAIR_WAITING":
    case "REPAIR_REFUSED":
      return repair(item.facts.assetId, item.entityId);
    case "ENTRY_WAITING":
      return { to: `/finance/entries/${item.entityId}` };
    case "ENTRY_REFUSED":
    case "RECEIPT_MISSING":
      // The workshop opens no entry; it reads what a repair cost on the repair.
      if (role !== undefined && canReadEntries(role)) return { to: `/finance/entries/${item.entityId}` };
      return item.facts.repair === null ? undefined : repair(item.facts.repair.assetId, item.facts.repair.id);
    case "PURCHASE_ORDER_WAITING":
    case "PURCHASE_ORDER_REFUSED":
      return { to: `/stock/orders/${item.entityId}` };
    case "TRANSFER_WAITING":
    case "TRANSFER_REFUSED":
      return { to: `/stock/transfers/${item.entityId}` };
    // A count has no page: the list shows waiting ones unless told otherwise, and `decide` opens one of them.
    case "COUNT_WAITING":
      return {
        to: "/stock/counts",
        search: { branch: "all", ...(item.status === "SETTLED" ? {} : { decide: item.entityId }) },
      };
    case "COUNT_REFUSED":
      return { to: "/stock/counts", search: { branch: "all", status: "REJECTED" } };
    case "DOCUMENT_EXPIRING":
    case "DOCUMENT_LAST_DAY":
      return { to: `/assets/${item.facts.assetId}/documents`, search: { panel: `document:${item.entityId}` } };
  }
}

export interface NotificationWords {
  title: string;
  /** Which record exactly: its number, what it is for, its amount. */
  detail: string;
  /** Why it was refused, in the words of whoever refused it. */
  reason: string | undefined;
}

const joined = (...parts: Array<string | null | undefined>) =>
  parts.filter((part) => part !== null && part !== undefined && part !== "").join(" · ");

export function notificationWords(item: NotificationItem, t: TFunction, locale: string | undefined): NotificationWords {
  const money = (minor: number, currency: string) =>
    formatMoney(minor, { currency, sign: { context: "record" }, ...(locale === undefined ? {} : { locale }) });
  const title = (values: Record<string, string>) => t(`notifications.events.${item.event}`, values);
  const reason = "reason" in item.facts ? (item.facts.reason ?? undefined) : undefined;

  switch (item.event) {
    case "WORK_ORDER_WAITING":
    case "WORK_ORDER_REFUSED":
    case "REPAIR_WAITING":
    case "REPAIR_REFUSED": {
      const { assetCode, number, description } = item.facts;
      const amount =
        "amountMinor" in item.facts && item.facts.amountMinor !== null
          ? money(item.facts.amountMinor, item.facts.currency)
          : undefined;
      return {
        title: title({ asset: assetCode }),
        // The description is last: it is the only part long enough to be cut.
        detail: joined(recordNumberText(t, "work_order", number), amount, description),
        reason,
      };
    }
    case "ENTRY_WAITING":
    case "ENTRY_REFUSED":
    case "RECEIPT_MISSING": {
      const { number, amountMinor, currency, description, direction } = item.facts;
      return {
        title: title({ direction, amount: money(amountMinor, currency) }),
        detail: joined(
          number,
          localizedLabel(
            { labelFr: item.facts.categoryLabelFr, labelEn: item.facts.categoryLabelEn },
            locale,
          ),
          description,
        ),
        reason,
      };
    }
    case "PURCHASE_ORDER_WAITING":
    case "PURCHASE_ORDER_REFUSED": {
      const { number, supplierName, amountMinor, currency } = item.facts;
      return {
        title: title({ supplier: supplierName }),
        detail: joined(recordNumberText(t, "purchase_order", number), money(amountMinor, currency)),
        reason,
      };
    }
    case "TRANSFER_WAITING":
    case "TRANSFER_REFUSED": {
      const { number, fromBranch, toBranch } = item.facts;
      return {
        title: title({ from: fromBranch, to: toBranch }),
        detail: recordNumberText(t, "transfer_order", number),
        reason,
      };
    }
    case "COUNT_WAITING":
    case "COUNT_REFUSED":
      return { title: title({ item: item.facts.itemName }), detail: item.facts.branchName, reason };
    case "DOCUMENT_EXPIRING":
    case "DOCUMENT_LAST_DAY":
      return {
        title: title({ asset: item.facts.assetCode }),
        detail: joined(
          localizedLabel(
            { labelFr: item.facts.documentTypeLabelFr, labelEn: item.facts.documentTypeLabelEn },
            locale,
          ),
          t(`notifications.${item.event === "DOCUMENT_LAST_DAY" ? "lastDay" : "expires"}`, {
            date: formatDate(item.facts.expiresAt, locale),
          }),
        ),
        reason,
      };
  }
}
