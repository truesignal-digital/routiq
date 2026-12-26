import { Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RepairSentBack } from "@routiq/contracts";
import { RecordFileRow } from "@/components/record-file-row.js";
import { formatDateTime } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";

/**
 * Why a finished repair came back: what is still wrong, who said so, when, and
 * the photos (#764). The manager who refused and the driver who reported read
 * the same; the name tells them apart. Quiet once it was repaired again.
 */
export function SentBackNote({ sentBack, issueId }: { sentBack: RepairSentBack; issueId: string }) {
  const { t, i18n } = useTranslation();
  const { reason, by, at, artifacts, open } = sentBack;
  return (
    <section
      aria-label={t("maintenance.sentBack.title")}
      className={cn("rounded-xl border p-3 text-sm", open && "border-destructive/40 bg-destructive/5")}
    >
      <h3 className={cn("flex items-center gap-2 font-semibold", open && "text-destructive")}>
        <Undo2 aria-hidden className="size-4 shrink-0" />
        {t("maintenance.sentBack.title")}
      </h3>
      <p className="mt-1 break-words whitespace-pre-line">{reason}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("maintenance.sentBack.by", {
          name: by.displayName ?? t("history.actor.unknown"),
          when: formatDateTime(at, i18n.resolvedLanguage),
        })}
      </p>
      {artifacts.length > 0 && (
        <ul aria-label={t("maintenance.sentBack.photos")} className="mt-2 divide-y rounded-lg border bg-background">
          {artifacts.map((photo, index) => (
            <RecordFileRow
              key={photo.artifactId}
              name={photo.originalFileName ?? t("vehicle.panel.photoNumber", { number: index + 1 })}
              mimeType={photo.mimeType}
              downloadPath={`/v1/issues/${issueId}/artifacts/${photo.artifactId}/download-url`}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
