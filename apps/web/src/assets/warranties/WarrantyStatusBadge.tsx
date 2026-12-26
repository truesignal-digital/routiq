import { CircleCheck, CircleX, Clock, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WarrantyState } from "@routiq/contracts";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

const LOOK: Record<WarrantyState, { tone: StatusBadgeTone; icon: LucideIcon }> = {
  IN_FORCE: { tone: "success", icon: CircleCheck },
  NOT_STARTED: { tone: "neutral", icon: Clock },
  EXPIRED: { tone: "neutral", icon: CircleX },
  KM_PASSED: { tone: "neutral", icon: CircleX },
  ENDED: { tone: "neutral", icon: CircleX },
};

/** Where a warranty stands today; null is a version another one replaced. */
export function WarrantyStatusBadge({ state }: { state: WarrantyState | null }) {
  const { t } = useTranslation();
  if (state === null) return <StatusBadge tone="neutral">{t("assets.warranties.replaced")}</StatusBadge>;
  const { tone, icon } = LOOK[state];
  return (
    <StatusBadge tone={tone} icon={icon}>
      {t(`assets.warranties.state.${state}`)}
    </StatusBadge>
  );
}
