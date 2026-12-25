import { useTranslation } from "react-i18next";
import type { TransferOrderStatus } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

const TONES = {
  WAITING_APPROVAL: "warning",
  APPROVED: "info",
  IN_TRANSIT: "info",
  COMPLETE: "success",
  REJECTED: "danger",
  CANCELLED: "neutral",
} as const satisfies Record<TransferOrderStatus, string>;

export function TransferStatusBadge({ status }: { status: TransferOrderStatus }) {
  const { t } = useTranslation();
  return <StatusBadge tone={TONES[status]}>{t(`stock.transfers.status.${status}`)}</StatusBadge>;
}
