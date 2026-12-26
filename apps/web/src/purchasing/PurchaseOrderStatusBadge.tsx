import { Ban, CircleX, Clock, PackageCheck, PackageOpen, ShoppingCart, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PurchaseOrderListItem, PurchaseOrderStatus } from "@routiq/contracts";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

type OrderState = Pick<PurchaseOrderListItem, "status" | "delivery">;

const LOOKS = {
  WAITING_APPROVAL: { tone: "warning", icon: Clock },
  APPROVED: { tone: "info", icon: ShoppingCart },
  REJECTED: { tone: "danger", icon: CircleX },
  CANCELLED: { tone: "neutral", icon: Ban },
} as const satisfies Record<PurchaseOrderStatus, { tone: StatusBadgeTone; icon: LucideIcon }>;

/** Where the order stands; once goods arrive, how much of it is in the store. */
export function orderStatusKey({ status, delivery }: OrderState) {
  return delivery === "COMPLETE" || delivery === "PARTIAL"
    ? (`stock.orders.delivery.${delivery}` as const)
    : (`stock.orders.status.${status}` as const);
}

export function PurchaseOrderStatusBadge({ order }: { order: OrderState }) {
  const { t } = useTranslation();
  const { tone, icon } =
    order.delivery === "COMPLETE"
      ? { tone: "success" as const, icon: PackageCheck }
      : order.delivery === "PARTIAL"
        ? { tone: "info" as const, icon: PackageOpen }
        : LOOKS[order.status];
  return (
    <StatusBadge tone={tone} icon={icon}>
      {t(orderStatusKey(order))}
    </StatusBadge>
  );
}
