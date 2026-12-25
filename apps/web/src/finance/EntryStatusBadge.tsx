import type { FinancialEntryListItem } from "@routiq/contracts";
import { CircleX, Clock, Undo2, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

export type EntryStatus = FinancialEntryListItem["status"];

/**
 * The only place an entry status gets its look (#177). A reversed entry is
 * neutral in colour but needs its own glyph, so every glyph is spelled out
 * rather than left to the tone defaults. Counted is the normal state: said
 * plainly, so a chip always means somebody has to look.
 */
const ENTRY_STATUS: Record<Exclude<EntryStatus, "POSTED">, { tone: StatusBadgeTone; icon: LucideIcon }> = {
  SUBMITTED: { tone: "warning", icon: Clock },
  REJECTED: { tone: "danger", icon: CircleX },
  REVERSED: { tone: "neutral", icon: Undo2 },
};

export function EntryStatusBadge({ status }: { status: EntryStatus }) {
  const { t } = useTranslation();
  if (status === "POSTED") {
    return <span className="text-muted-foreground">{t("finance.entries.status.POSTED")}</span>;
  }
  const { tone, icon } = ENTRY_STATUS[status];
  return (
    <StatusBadge tone={tone} icon={icon}>
      {t(`finance.entries.status.${status}`)}
    </StatusBadge>
  );
}
