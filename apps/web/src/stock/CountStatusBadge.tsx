import { useTranslation } from "react-i18next";
import type { StockCountListItem } from "@routiq/contracts";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";
import { countStanding, type CountStanding } from "./count-standing.js";

const TONES: Record<CountStanding, StatusBadgeTone> = {
  SUBMITTED: "warning",
  RECOUNT: "warning",
  APPROVED: "success",
  REJECTED: "danger",
};

export function CountStatusBadge({ count }: { count: Pick<StockCountListItem, "status" | "stale"> }) {
  const { t } = useTranslation();
  const standing = countStanding(count);
  return <StatusBadge tone={TONES[standing]}>{t(`stock.counts.status.${standing}`)}</StatusBadge>;
}
