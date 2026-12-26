import type { ImportSummary } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

type ImportStatus = "DRAFT" | "RUNNING" | "FINISHED" | "LEFT" | "REFUSED" | "STOPPED";

const IMPORT_STATUS_TONE: Record<ImportStatus, StatusBadgeTone> = {
  DRAFT: "neutral",
  RUNNING: "info",
  FINISHED: "success",
  LEFT: "warning",
  REFUSED: "warning",
  STOPPED: "danger",
};

function statusOf({ run, left = 0 }: Pick<ImportSummary, "run" | "left">): ImportStatus {
  if (run === undefined) return "DRAFT";
  if (run.state !== "FINISHED") return run.state;
  return run.refused > 0 ? "REFUSED" : left > 0 ? "LEFT" : "FINISHED";
}

/** Where an import stands. Rows refused or still to fix are named on the badge: a plain "finished" would hide them. */
export function ImportStatusBadge({ record }: { record: Pick<ImportSummary, "run" | "left"> }) {
  const { t } = useTranslation();
  const status = statusOf(record);
  return <StatusBadge tone={IMPORT_STATUS_TONE[status]}>{t(`imports.status.${status}`, { count: (status === "LEFT" ? record.left : record.run?.refused) ?? 0 })}</StatusBadge>;
}
