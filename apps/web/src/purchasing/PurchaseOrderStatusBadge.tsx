import { useTranslation } from "react-i18next";
import type { PurchaseOrderListItem, PurchaseOrderStatus } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

const TONES = {
  WAITING_APPROVAL: "warning",
  APPROVED: "info",
  REJECTED: "danger",
  CANCELLED: "neutral",
} as const satisfies Record<PurchaseOrderStatus, string>;

/** Where the order stands; once goods arrive, how much of it is in the store. */
export function PurchaseOrderStatusBadge({
  order: { status, delivery },
}: {
  order: Pick<PurchaseOrderListItem, "status" | "delivery">;
}) {
  const { t } = useTranslation();
  if (delivery === "PARTIAL" || delivery === "COMPLETE") {
    return (
      <StatusBadge tone={delivery === "COMPLETE" ? "success" : "info"}>{t(`stock.orders.delivery.${delivery}`)}</StatusBadge>
    );
  }
  return <StatusBadge tone={TONES[status]}>{t(`stock.orders.status.${status}`)}</StatusBadge>;
}
