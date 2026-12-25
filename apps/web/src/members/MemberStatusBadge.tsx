import type { MemberStatus } from "@routiq/contracts";
import { CircleCheck, CirclePause, KeyRound, Lock, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

/** A locked member waits for an administrator; one with a PIN to choose has only to sign in. */
const MEMBER_STATUS: Record<MemberStatus, { tone: StatusBadgeTone; icon: LucideIcon }> = {
  ACTIVE: { tone: "success", icon: CircleCheck },
  PIN_PENDING: { tone: "info", icon: KeyRound },
  LOCKED: { tone: "warning", icon: Lock },
  DEACTIVATED: { tone: "neutral", icon: CirclePause },
};

export function MemberStatusBadge({ status }: { status: MemberStatus }) {
  const { t } = useTranslation();
  const { tone, icon } = MEMBER_STATUS[status];
  return (
    <StatusBadge tone={tone} icon={icon}>
      {t(`users.status.${status}`)}
    </StatusBadge>
  );
}
