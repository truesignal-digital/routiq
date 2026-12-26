import type { ImportSummary } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

type ImportStatus = "DRAFT" | "RUNNING" | "FINISHED" | "REFUSED" | "STOPPED";

const IMPORT_STATUS_TONE: Record<ImportStatus, StatusBadgeTone> = {
  DRAFT: "neutral",
  RUNNING: "info",
  FINISHED: "success",
  REFUSED: "warning",
  STOPPED: "danger",
};

function statusOf({ run }: Pick<ImportSummary, "run">): ImportStatus {
  if (run === undefined) return "DRAFT";
  return run.state === "FINISHED" && run.refused > 0 ? "REFUSED" : run.state;
}

/** Where an import stands. Refused rows are named on the badge: a plain "finished" would hide them. */
export function ImportStatusBadge({ record }: { record: Pick<ImportSummary, "run"> }) {
  const { t } = useTranslation();
  const status = statusOf(record);
  return <StatusBadge tone={IMPORT_STATUS_TONE[status]}>{t(`imports.status.${status}`, { count: record.run?.refused ?? 0 })}</StatusBadge>;
}
