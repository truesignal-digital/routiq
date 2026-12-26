import type { ImportRow, ImportRowState } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";
import { isRecordRow } from "./steps.js";

const IMPORT_ROW_STATUS_TONE: Record<ImportRowState, StatusBadgeTone> = {
  READY: "neutral",
  TO_FIX: "warning",
  EXISTING: "neutral",
  LEFT_OUT: "neutral",
  SAVED: "success",
};

/** What will happen to one line of the file, or that it was never a record. */
export function ImportRowStatusBadge({ row }: { row: ImportRow }) {
  const { t } = useTranslation();
  return (
    <StatusBadge tone={IMPORT_ROW_STATUS_TONE[row.state]}>
      {isRecordRow(row) ? t(`imports.rows.states.${row.state}`) : t("imports.rows.notARecord")}
    </StatusBadge>
  );
}
