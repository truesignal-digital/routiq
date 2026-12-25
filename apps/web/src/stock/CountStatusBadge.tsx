import { useTranslation } from "react-i18next";
import type { StockCountStatus } from "@routiq/contracts";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

const TONES: Record<StockCountStatus, StatusBadgeTone> = {
  SUBMITTED: "warning",
  APPROVED: "success",
  REJECTED: "danger",
};

export function CountStatusBadge({ status }: { status: StockCountStatus }) {
  const { t } = useTranslation();
  return <StatusBadge tone={TONES[status]}>{t(`stock.counts.status.${status}`)}</StatusBadge>;
}
