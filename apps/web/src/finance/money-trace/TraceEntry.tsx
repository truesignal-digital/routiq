import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { EntryEvidenceFile, FinancialEntryDetail } from "@routiq/contracts";
import { useActiveSession } from "@/auth/store.js";
import { ErrorState, LoadingState } from "@/components/page.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import { Fact } from "@/components/record-page.js";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { entryAssets } from "@/finance/EntryPage.js";
import { cancellationReasonWords } from "@/finance/model.js";
import { useEntry } from "@/finance/useEntry.js";
import { formatDate, formatMoney, localizedLabel } from "@/lib/format.js";
import { authed } from "@/lib/list-query.js";
import { TraceHeader } from "./TraceHeader.js";

/** The end of the trace: the entry someone recorded, its receipt, and who approved it. */
export function TraceEntry({
  entryId,
  waits,
  onBack,
}: {
  entryId: string;
  /** Who still has to approve it, when the sum left it out. */
  waits: string | undefined;
  onBack: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const query = useEntry(entryId);
  const entry = query.data;
  return (
    <>
      <TraceHeader
        title={
          entry === undefined
            ? t("trace.entry.title")
            : formatMoney(entry.amountMinor, { currency: entry.currency, sign: { context: "record" } })
        }
        description={
          entry === undefined
            ? undefined
            : t(entry.direction === "REVENUE" ? "trace.entry.revenue" : "trace.entry.expense", {
                category: localizedLabel(entry.category, i18n.resolvedLanguage),
              })
        }
        onBack={onBack}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {query.isPending ? (
          <LoadingState label={t("trace.loading")} rowClassName="h-11" />
        ) : entry === undefined ? (
          <ErrorState
            message={t("trace.failed")}
            retryLabel={t("trace.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <EntryFacts entry={entry} waits={waits} />
        )}
      </div>
      <div className="shrink-0 border-t p-3">
        <Link
          to="/finance/entries/$entryId"
          params={{ entryId }}
          className={buttonVariants({ variant: "outline", className: "w-full" })}
        >
          {t("trace.entry.open")}
        </Link>
      </div>
    </>
  );
}

function EntryFacts({ entry, waits }: { entry: FinancialEntryDetail; waits: string | undefined }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const assets = entryAssets(entry);
  const person = (name: string | null) => name ?? t("history.actor.unknown");
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
        <Fact label={t("trace.entry.what")} value={entry.description} wide />
        <Fact
          label={t(entry.direction === "REVENUE" ? "trace.entry.from" : "trace.entry.paidTo")}
          value={entry.counterpartyName}
        />
        <Fact label={t("trace.entry.vehicle")} value={assets.map((asset) => asset.code).join(", ")} />
        <Fact label={t("trace.entry.date")} value={formatDate(entry.economicDate, language)} />
        <Fact label={t("trace.entry.recordedBy")} value={person(entry.recordedBy.displayName)} />
        <Fact
          label={t("trace.entry.approvedBy")}
          wide
          value={
            entry.approval !== null
              ? t("trace.entry.approvedOn", {
                  name: person(entry.approval.by.displayName),
                  date: formatDate(entry.approval.at, language),
                })
              : entry.status === "SUBMITTED"
                ? (waits ?? t("trace.entry.toApprove"))
                : t("trace.entry.noApproval")
          }
        />
        {entry.cancellation !== null && (
          <Fact label={t("trace.cancelled")} value={cancellationReasonWords(entry.cancellation, t)} wide />
        )}
      </dl>
      <Receipt entry={entry} />
    </div>
  );
}

const PICTURES = new Set(["image/jpeg", "image/png", "image/webp"]);

function Receipt({ entry }: { entry: FinancialEntryDetail }) {
  const { t } = useTranslation();
  const files = entry.evidenceFiles;
  const pictures = files.filter((file) => PICTURES.has(file.mimeType));
  const others = files.filter((file) => !PICTURES.has(file.mimeType));
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{t("trace.entry.receipt")}</h3>
      {files.length === 0 && <p className="text-sm">{t(`finance.entries.detail.evidence.${entry.evidence.state}`)}</p>}
      {pictures.map((file) => (
        <ReceiptPicture key={file.artifactId} entryId={entry.id} file={file} />
      ))}
      {others.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {others.map((file) => (
            <RecordFileRow
              key={file.artifactId}
              name={file.originalFileName ?? file.mimeType}
              mimeType={file.mimeType}
              downloadPath={receiptPath(entry.id, file)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

const receiptPath = (entryId: string, file: EntryEvidenceFile) =>
  `/v1/finance/entries/${entryId}/evidence/${file.artifactId}/download-url`;

/** The photo in place, not in a dialog over this one. Its address expires, so it is never kept. */
function ReceiptPicture({ entryId, file }: { entryId: string; file: EntryEvidenceFile }) {
  const { t } = useTranslation();
  const session = useActiveSession();
  const { data: url, isPending } = useQuery({
    queryKey: ["ws", session?.workspaceSlug, "finance", "receipt-url", entryId, file.artifactId],
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: authed(async (token, signal) => {
      const response = await fetch(receiptPath(entryId, file), {
        headers: { authorization: `Bearer ${token}` },
        ...(signal === undefined ? {} : { signal }),
      });
      if (!response.ok) throw new Error(`RECEIPT_${response.status}`);
      return ((await response.json()) as { url: string }).url;
    }),
  });
  if (isPending) return <Skeleton className="h-48 w-full rounded-lg" role="status" aria-label={t("vehicle.panel.pictureLoading")} />;
  if (url === undefined) return <p className="text-sm">{t("vehicle.panel.pictureFailed")}</p>;
  return <img src={url} alt={t("trace.entry.receiptAlt")} className="mt-1 max-h-96 w-full rounded-lg border object-contain" />;
}
