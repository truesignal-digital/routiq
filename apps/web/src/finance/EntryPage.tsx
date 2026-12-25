import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Ban, Banknote, FileWarning, Hourglass, RotateCw, Undo2 } from "lucide-react";
import type { FinancialEntryDetail } from "@routiq/contracts";
import { RecordText } from "@/components/record-number";
import { ContextBox, ContextRow, Fact, FactsSection } from "@/components/record-page.js";
import type { StatusBlockProps } from "@/components/status-block.js";
import { Button } from "@/components/ui/button";
import { useCommandLabel } from "@/commands/labels.js";
import { entryName } from "@/finance/entry-name.js";
import { EntryLinks, visibleEntryLinks } from "@/finance/EntryLinks.js";
import { EntryPostings, EntryReceipt } from "@/finance/EntrySummary.js";
import { SettlementBlock } from "@/finance/payments/SettlementBlock.js";
import { owedSentence } from "@/finance/payments/words.js";
import { ReversalLink } from "@/finance/ReversalLink.js";
import { amountKind, cancellationReasonWords, entryAssets, isFuelEntry, rejectedBy } from "@/finance/model.js";
import { useMeContext } from "@/auth/me.js";
import {
  formatDate,
  formatLitres,
  formatMoney,
  formatMonth,
  formatPaymentMethod,
  localizedLabel,
  startOfSentence,
} from "@/lib/format.js";

export const ENTRY_TABS = ["overview", "receipt", "history"] as const;
export type EntryTab = (typeof ENTRY_TABS)[number];

/** What the entry page lets this viewer do, worked out once by the screen. */
export interface EntryAbilities {
  /** Approve and Reject: an approver on someone else's entry, inside their band. */
  decide: boolean;
  /** An approver kept from deciding by their band: the Director decides. */
  aboveBand: boolean;
  /** Attach a receipt (the receipt is missing and the viewer may attach it). */
  attach: boolean;
  /** Edit the pending entry (its author, one line). */
  edit: boolean;
  /** Record the refused entry again: whoever recorded it, until they have. */
  recordAgain: boolean;
  /** A receipt may join the entry, whether or not one is expected. */
  addReceipt: boolean;
}

/** What this viewer may pay or take back on the entry: the page's main action when there is some. */
export function payableSettlement(entry: FinancialEntryDetail) {
  const { settlement } = entry;
  if (settlement == null || settlement.owed === null || !settlement.canPay || entry.status === "SUBMITTED") return undefined;
  return { ...settlement, owed: settlement.owed };
}

/**
 * The status block's sentence for an entry, when something waits or blocks:
 * waiting for approval, rejected, cancelled, a cancellation, a missing
 * receipt. Nothing for a posted entry with its paperwork in order.
 */
export function useEntryStatus(
  entry: FinancialEntryDetail,
  can: EntryAbilities,
  actions: { decision: ReactNode; attach: ReactNode; recordAgain: ReactNode; pay: ReactNode },
): Omit<StatusBlockProps, "phoneAction"> | undefined {
  const { t, i18n } = useTranslation();
  const recorder = entry.recordedBy.displayName ?? t("history.actor.unknown");
  const payable = payableSettlement(entry);
  const pay = payable === undefined ? undefined : actions.pay;

  if (entry.status === "SUBMITTED") {
    return {
      tone: "waiting",
      icon: Hourglass,
      lead: t(can.decide ? "finance.entries.detail.statusBlock.waitingYou" : "finance.entries.detail.statusBlock.waiting"),
      follow: [
        ...(entry.litresAboveTank === null
          ? []
          : [
              t("finance.entries.detail.statusBlock.aboveTank", {
                litres: formatLitres(entry.litres ?? 0, i18n.language),
                tank: formatLitres(entry.litresAboveTank, i18n.language),
              }),
            ]),
        can.aboveBand
          ? t("finance.entries.detail.directionDecides")
          : t("finance.entries.detail.statusBlock.waitingFollow", { approver: entry.approver ?? "FINANCE" }),
      ].join(" "),
      action: can.decide ? actions.decision : undefined,
    };
  }

  if (entry.status === "REJECTED") {
    const recordedAgain = entry.rejection?.recordedAgain;
    return {
      tone: "critical",
      icon: Ban,
      lead: t("finance.entries.detail.statusBlock.rejected", rejectedBy(entry)),
      follow: [
        entry.rejectedReason === null
          ? t("finance.entries.detail.statusBlock.rejectedFollow")
          : t("finance.entries.detail.statusBlock.rejectedReason", { reason: entry.rejectedReason }),
        ...(can.recordAgain
          ? [t("finance.entries.detail.statusBlock.recordAgainHint", { direction: entry.direction })]
          : []),
      ].join(" "),
      ...(recordedAgain == null
        ? {}
        : {
            notes: [
              {
                key: "recordedAgain",
                icon: RotateCw,
                body: (
                  <Link
                    to="/finance/entries/$entryId"
                    params={{ entryId: recordedAgain.entryId }}
                    className="underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground"
                  >
                    <RecordText
                      text={t("finance.entries.detail.statusBlock.recordedAgain", { number: recordedAgain.entryNumber })}
                      numbers={[recordedAgain.entryNumber]}
                    />
                  </Link>
                ),
              },
            ],
          }),
      action: can.recordAgain ? actions.recordAgain : pay,
    };
  }

  const reason =
    entry.cancellation === null
      ? null
      : t("finance.entries.detail.statusBlock.cancelledReason", {
          reason: cancellationReasonWords(entry.cancellation, t),
        });

  if (entry.reversesEntryId !== null) {
    return {
      tone: "neutral",
      icon: Undo2,
      lead: t("finance.entries.detail.statusBlock.cancellation"),
      follow: reason,
      notes: [
        {
          key: "reverses",
          icon: Undo2,
          body: <ReversalLink entryId={entry.reversesEntryId} type="reverses" />,
        },
      ],
      action: pay,
    };
  }

  if (entry.status === "REVERSED" || entry.reversedByEntryId !== null) {
    return {
      tone: "neutral",
      icon: Undo2,
      lead: t("finance.entries.detail.statusBlock.cancelled"),
      follow: reason,
      ...(entry.reversedByEntryId === null
        ? {}
        : {
            notes: [
              {
                key: "reversedBy",
                icon: Undo2,
                body: <ReversalLink entryId={entry.reversedByEntryId} type="reversedBy" />,
              },
            ],
          }),
      action: pay,
    };
  }

  if (payable !== undefined) {
    return {
      tone: "waiting",
      icon: Banknote,
      lead: owedSentence(
        t,
        payable.owed.kind,
        payable.party,
        formatMoney(payable.owed.amountMinor, { currency: payable.currency, locale: i18n.language }),
      ),
      follow:
        entry.evidence.state === "NOT_SUPPLIED" ? t("finance.entries.detail.statusBlock.noReceipt") : null,
      action: pay,
    };
  }

  if (entry.evidence.state === "NOT_SUPPLIED") {
    return {
      tone: "waiting",
      icon: FileWarning,
      lead: t("finance.entries.detail.statusBlock.noReceipt"),
      follow: t("finance.entries.detail.statusBlock.noReceiptFollow", { name: recorder }),
      action: can.attach ? actions.attach : undefined,
    };
  }

  return undefined;
}

/**
 * The entry's Overview: its facts in the groups of the form that recorded it.
 * A value nobody recorded reads "Not recorded", with "Add" for its author
 * while it waits (the only time it may still change in place, ADR-0008).
 */
export function EntryOverview({
  entry,
  can,
  onEdit,
  onAttach,
}: {
  entry: FinancialEntryDetail;
  can: EntryAbilities;
  onEdit: () => void;
  onAttach: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const addable = can.edit ? onEdit : undefined;
  const assets = entryAssets(entry);

  return (
    <div className="flex flex-col gap-5">
      <FactsSection title={t("finance.entries.detail.sections.what")}>
        <Fact label={t("finance.entries.detail.category")} value={localizedLabel(entry.category, locale)} />
        <Fact label={t("finance.entries.detail.date")} value={formatDate(entry.economicDate, locale)} />
        {/* The page is titled with these words already, unless parts from the store name the entry. */}
        {(entry.description === null || entry.description !== entryName(entry, locale)) && (
          <Fact label={t("finance.entries.detail.description")} value={entry.description} onAdd={addable} wide />
        )}
        <Fact
          label={t("finance.entries.detail.truck")}
          value={
            assets.length === 0 ? null : (
              <span className="flex flex-wrap gap-x-3">
                {assets.map((asset) => (
                  <Link
                    key={asset.id}
                    to="/assets/$assetId"
                    params={{ assetId: asset.id }}
                    className="tabular-nums underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground"
                  >
                    {asset.code}
                  </Link>
                ))}
              </span>
            )
          }
          onAdd={addable}
        />
        {entry.postedAt !== null && (
          <Fact label={t("finance.entries.detail.postingDate")} value={formatDate(entry.postedAt, locale)} />
        )}
      </FactsSection>

      <FactsSection title={t("finance.entries.detail.sections.howMuch")}>
        <Fact
          label={t("finance.entries.detail.amount")}
          value={
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-base font-semibold tabular-nums">
                {formatMoney(entry.amountMinor, { currency: entry.currency, locale, sign: { context: "record" } })}
              </span>
              <span className="text-muted-foreground">
                {t("finance.entries.detail.amountKind", { kind: amountKind(entry) })}
              </span>
            </span>
          }
        />
        {isFuelEntry(entry) && (
          <Fact
            label={t("finance.record.litresLabel")}
            value={entry.litres === null ? null : formatLitres(entry.litres, locale)}
            onAdd={addable}
          />
        )}
        {!entry.settlement && (
          <Fact label={t("finance.entries.detail.paymentMethod")} value={formatPaymentMethod(entry.paymentMethod, t)} />
        )}
        <Fact label={t("finance.entries.detail.counterparty")} value={entry.counterpartyName} onAdd={addable} />
        <Fact
          label={t("finance.entries.detail.recordedByLabel")}
          value={entry.recordedBy.displayName ?? t("history.actor.unknown")}
        />
        <Fact
          label={t("finance.entries.detail.paymentReference")}
          value={entry.paymentReference === null ? null : <span className="tabular-nums">{entry.paymentReference}</span>}
          onAdd={addable}
        />
        {entry.sourceReference !== null && (
          <Fact
            label={t("finance.entries.detail.sourceReference")}
            value={<span className="tabular-nums">{entry.sourceReference}</span>}
          />
        )}
        {entry.settlement && (
          <div className="sm:col-span-2">
            <SettlementBlock
              settlement={entry.settlement}
              expense={{ number: entry.entryNumber, name: entryName(entry, locale) }}
              payElsewhere={!can.recordAgain && payableSettlement(entry) !== undefined}
            />
          </div>
        )}
      </FactsSection>

      {entry.postings.length > 1 && (
        <FactsSection title={t("finance.entries.detail.postings")}>
          <div className="sm:col-span-2">
            <EntryPostings entry={entry} heading={false} />
          </div>
        </FactsSection>
      )}

      {/* A cancellation carries no receipt of its own; the original does. */}
      {entry.reversesEntryId === null && (
        <FactsSection title={t("finance.entries.detail.sections.proof")}>
          <Fact
            label={t("finance.entries.detail.receipt")}
            value={
              entry.evidence.state === "NOT_SUPPLIED"
                ? null
                : t(`finance.entries.detail.evidence.${entry.evidence.state}`)
            }
            onAdd={can.attach ? onAttach : undefined}
          />
          <Fact
            label={t("finance.entries.detail.files")}
            value={t("finance.entries.detail.fileCount", { count: entry.evidenceFiles.length })}
          />
        </FactsSection>
      )}
    </div>
  );
}

/**
 * The Receipt tab: the files behind the entry, each opened through the entry.
 * An entry with none can take one found later, even where none was expected.
 */
export function EntryReceiptTab({
  entry,
  onAttach,
}: {
  entry: FinancialEntryDetail;
  onAttach: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  if (entry.reversesEntryId !== null) {
    return <p className="text-sm text-muted-foreground">{t("finance.entries.detail.cancellationNoReceipt")}</p>;
  }
  return (
    <div className="flex flex-col items-start gap-3 [&>section]:w-full">
      <EntryReceipt entry={entry} />
      {onAttach !== undefined && entry.evidenceFiles.length === 0 && (
        <Button variant="outline" onClick={onAttach}>
          {label("attach-evidence")}
        </Button>
      )}
    </div>
  );
}

/** The context column's money box: the amount and what it counts toward. */
export function EntryMoneyBox({ entry }: { entry: FinancialEntryDetail }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <ContextBox title={t("finance.entries.detail.amount")}>
      <p className="mb-2 text-2xl font-semibold tracking-tight tabular-nums">
        {formatMoney(entry.amountMinor, { currency: entry.currency, locale, sign: { context: "record" } })}
      </p>
      <dl>
        <ContextRow
          label={t("finance.entries.detail.kind")}
          value={t("finance.entries.detail.amountKind", { kind: amountKind(entry) })}
        />
        <ContextRow
          label={t("finance.entries.detail.counted")}
          value={t("finance.entries.detail.countedWhen", { status: entry.status })}
        />
        <ContextRow
          label={t("finance.entries.detail.month")}
          value={
            entry.postingPeriodCode === null
              ? t("finance.entries.detail.notPosted")
              : startOfSentence(formatMonth(entry.postingPeriodCode, locale), locale)
          }
        />
      </dl>
    </ContextBox>
  );
}

/** The records the entry belongs to: its trucks, its trip, its work order. */
export function EntryLinked({ entry }: { entry: FinancialEntryDetail }) {
  const { t } = useTranslation();
  const me = useMeContext();
  const assets = entryAssets(entry);
  const links = visibleEntryLinks(entry.links, me?.enabledModules);
  const none = assets.length === 0 && !links.trip && !links.workOrder;

  return (
    <ContextBox title={t("record.linked")}>
      {none ? (
        <p className="text-muted-foreground">{t("finance.entries.detail.notLinked")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {assets.map((asset) => (
            <Link
              key={asset.id}
              to="/assets/$assetId"
              params={{ assetId: asset.id }}
              className="inline-flex min-h-11 items-center tabular-nums underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground"
            >
              {asset.code}
            </Link>
          ))}
          <EntryLinks links={entry.links} />
        </div>
      )}
    </ContextBox>
  );
}
