import { useTranslation } from "react-i18next";
import type { PurchaseOrderStatus } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

const TONES = {
  WAITING_APPROVAL: "warning",
  APPROVED: "info",
  REJECTED: "danger",
  CANCELLED: "neutral",
} as const satisfies Record<PurchaseOrderStatus, string>;

export function PurchaseOrderStatusBadge({ status }: { status: PurchaseOrderStatus }) {
  const { t } = useTranslation();
  return <StatusBadge tone={TONES[status]}>{t(`stock.orders.status.${status}`)}</StatusBadge>;
}
