import { useTranslation } from "react-i18next";
import type { EntryEvidenceFile, FinancialEntryDetail } from "@routiq/contracts";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { RecordHistorySheet } from "@/components/record-history-sheet.js";
import { useMeContext } from "@/auth/me.js";
import { EntryLinks, visibleEntryLinks } from "@/finance/EntryLinks.js";
import { EntryStatusBadge } from "@/finance/EntryStatusBadge.js";
import { entryName } from "@/finance/entry-name.js";
import { SettlementBlock } from "@/finance/payments/SettlementBlock.js";
import { useEntry } from "@/finance/useEntry.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import {
  formatDate,
  formatDateTime,
  formatLitres,
  formatMoney,
  formatPaymentMethod,
  localizedLabel,
  notRecorded,
} from "@/lib/format.js";
import { FileText } from "lucide-react";
import { amountKind, entryAssets, isFuelEntry } from "@/finance/model.js";
import { cn } from "@/lib/utils.js";

/**
 * The entry as a reader needs it before deciding on it: fields, postings,
 * receipt and history. Shared by the detail route and the row drawers of the
 * entries list and the approvals queue. It owns the read so any host can drop
 * it in without threading the query through; react-query dedupes the callers
 * onto one request.
 */
export function EntrySummary({
  entryId,
  payElsewhere,
}: {
  entryId: string;
  /** The host offers the payment as its main action, so the block does not. */
  payElsewhere?: boolean | undefined;
}) {
  const { t, i18n } = useTranslation();
  const entryQuery = useEntry(entryId);
  const me = useMeContext();

  if (entryQuery.isPending) {
    return <LoadingState label={t("finance.entries.loading")} />;
  }

  if (entryQuery.isError) {
    return (
      <ErrorState
        message={t("finance.entries.loadFailed")}
        retryLabel={t("finance.entries.retry")}
        onRetry={() => void entryQuery.refetch()}
      />
    );
  }

  const entry = entryQuery.data;

  if (entry === undefined) {
    return (
      <EmptyState
        icon={<FileText className="size-7" aria-hidden />}
        message={t("finance.entries.detail.notFound")}
      />
    );
  }

  const assets = entryAssets(entry);

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            {t("finance.entries.detail.status")}
          </dt>
          <dd className="mt-1">
            <EntryStatusBadge status={entry.status} />
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            {t("finance.entries.detail.category")}
          </dt>
          <dd className="mt-1">{localizedLabel(entry.category)}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            {t("finance.entries.detail.amount")}
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="tabular-nums text-lg font-semibold">
              {formatMoney(entry.amountMinor, { currency: entry.currency, sign: { context: "record" } })}
            </span>
            <span className="text-sm text-muted-foreground">
              {t("finance.entries.detail.amountKind", { kind: amountKind(entry) })}
            </span>
          </dd>
        </div>
        {isFuelEntry(entry) && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">{t("finance.record.litresLabel")}</dt>
            <dd className="mt-1 tabular-nums">
              {entry.litres === null ? notRecorded() : formatLitres(entry.litres)}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            {t("finance.entries.detail.recordedByLabel")}
          </dt>
          <dd className="mt-1">{entry.recordedBy.displayName ?? t("history.actor.unknown")}</dd>
        </div>
        {entry.postings.length === 1 && assets.length > 0 && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.truck")}
            </dt>
            <dd className="mt-1 tabular-nums">{assets.map((asset) => asset.code).join(", ")}</dd>
          </div>
        )}
        <div>
          <dt className="text-xs font-semibold text-muted-foreground">
            {t("finance.entries.detail.date")}
          </dt>
          <dd className="mt-1">{formatDate(entry.economicDate)}</dd>
        </div>
        {entry.postedAt && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.postingDate")}
            </dt>
            <dd className="mt-1">{formatDate(entry.postedAt)}</dd>
          </div>
        )}
        {entry.counterpartyName && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.counterparty")}
            </dt>
            <dd className="mt-1">{entry.counterpartyName}</dd>
          </div>
        )}
        {Object.values(visibleEntryLinks(entry.links, me?.enabledModules)).some(Boolean) && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.linkedTo")}
            </dt>
            <dd className="mt-1">
              <EntryLinks links={entry.links} />
            </dd>
          </div>
        )}
        {entry.settlement ? (
          <div className="sm:col-span-2">
            <SettlementBlock
              settlement={entry.settlement}
              expense={{ number: entry.entryNumber, name: entryName(entry, i18n.language) }}
              payElsewhere={payElsewhere}
            />
          </div>
        ) : (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.paymentMethod")}
            </dt>
            <dd className="mt-1">{formatPaymentMethod(entry.paymentMethod, t)}</dd>
          </div>
        )}
        {/* The panel is titled with these words already, unless parts from the store name the entry. */}
        {entry.description && entry.description !== entryName(entry, i18n.language) && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.description")}
            </dt>
            <dd className="mt-1">{entry.description}</dd>
          </div>
        )}
        {entry.paymentReference && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.paymentReference")}
            </dt>
            <dd className="mt-1 tabular-nums text-sm">{entry.paymentReference}</dd>
          </div>
        )}
        {entry.sourceReference && (
          <div>
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.sourceReference")}
            </dt>
            <dd className="mt-1 tabular-nums text-sm">{entry.sourceReference}</dd>
          </div>
        )}
        {entry.rejectedReason && (
          <div className="sm:col-span-2">
            <dt className="text-xs font-semibold text-muted-foreground">
              {t("finance.entries.detail.rejectedReason")}
            </dt>
            <dd className="mt-1">{entry.rejectedReason}</dd>
          </div>
        )}
      </dl>
      {/* One line only repeats the amount and the truck above. */}
      {entry.postings.length > 1 && <EntryPostings entry={entry} />}
      {/* A reversal carries no receipt of its own; the original does. */}
      {entry.reversesEntryId === null && <EntryReceipt entry={entry} />}
      <div>
        <RecordHistorySheet entityType="financial_entry" entityId={entry.id} />
      </div>
    </div>
  );
}

/** The entry's posting lines; `heading={false}` when a titled section already names them. */
export function EntryPostings({ entry, heading = true }: { entry: FinancialEntryDetail; heading?: boolean }) {
  const { t } = useTranslation();
  if (entry.postings.length === 0) return null;
  return (
    <section>
      {heading && (
        <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
          {t("finance.entries.detail.postings")}
        </h3>
      )}
      <ul className="divide-y rounded-lg border">
        {entry.postings.map((posting) => (
          <li key={posting.lineNo} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <div className="flex min-w-0 flex-col">
              <span className="font-medium">{localizedLabel(posting.category)}</span>
              {posting.assetCode && (
                <span className="text-xs text-muted-foreground">{posting.assetCode}</span>
              )}
            </div>
            <span className="tabular-nums font-semibold whitespace-nowrap">
              {formatMoney(posting.amountMinor, { currency: entry.currency })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EntryReceipt({ entry }: { entry: FinancialEntryDetail }) {
  const { t } = useTranslation();
  const missing = entry.evidence.state === "NOT_SUPPLIED";
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 className="text-xs font-semibold text-muted-foreground">
          {t("finance.entries.detail.receipt")}
        </h3>
        {!missing && (
          <span className="text-xs text-muted-foreground">
            {t(`finance.entries.detail.evidence.${entry.evidence.state}`)}
          </span>
        )}
      </div>
      {entry.evidenceFiles.length === 0 ? (
        <p className={cn("text-sm", missing ? "text-destructive" : "text-muted-foreground")}>
          {t(missing ? "finance.entries.detail.evidence.NOT_SUPPLIED" : "finance.entries.detail.noReceiptFile")}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {entry.evidenceFiles.map((file) => (
            <ReceiptFileRow key={file.artifactId} entryId={entry.id} file={file} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** A receipt opens through the entry-scoped route, never the workspace-wide one. */
function ReceiptFileRow({ entryId, file }: { entryId: string; file: EntryEvidenceFile }) {
  const { t, i18n } = useTranslation();
  return (
    <RecordFileRow
      name={file.originalFileName ?? file.mimeType}
      mimeType={file.mimeType}
      meta={t(`finance.entries.detail.evidenceVia.${file.via}`, {
        date: formatDateTime(file.attachedAt, i18n.language),
        name: file.attachedBy.displayName ?? t("history.actor.unknown"),
      })}
      downloadPath={`/v1/finance/entries/${entryId}/evidence/${file.artifactId}/download-url`}
    />
  );
}
