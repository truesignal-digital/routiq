import type { FinancialEntryDetail } from "@routiq/contracts";
import { formatDate, formatLitres, formatMoney, formatPaymentMethod, localizedLabel } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { sentences, signedAlready, type Paper, type PaperContext, type PaperFact, type PaperNotice, type PaperTotal } from "@/print/paper.js";
import { visibleEntryLinks } from "./EntryLinks.js";
import { amountKind, cancellationReasonWords, entryAssets, isFuelEntry } from "./model.js";

/** The voucher the cash desk keeps for one entry: who got the money, for what, and who agreed. */
export function entryPaper(entry: FinancialEntryDetail, context: PaperContext): Paper {
  const { t, locale } = context;
  const expense = entry.direction === "EXPENSE";
  const cancels = entry.reversesEntryId !== null;
  const over = entry.status === "REJECTED" || entry.status === "REVERSED";
  const day = (value: string | null | undefined) => formatDate(value, locale) || null;
  const money = (minor: number) => formatMoney(minor, { currency: entry.currency, locale });
  const vehicle = entryAssets(entry).map(({ code }) => code).join(", ");
  const { settlement } = entry;
  const totals: PaperTotal[] = [
    { label: t("stock.receive.total"), value: money(entry.amountMinor), strong: true, struck: over },
    ...(settlement != null && settlement.paidOutMinor !== 0
      ? [{ label: t("finance.owed.columns.paid"), value: money(settlement.paidOutMinor) }]
      : []),
    ...(settlement?.owed == null
      ? []
      : [{ label: t(`money.left.${settlement.owed.kind}`), value: money(settlement.owed.amountMinor) }]),
  ];
  const signatures: Paper["signatures"] = [
    { label: t("signatures.recordedBy"), name: entry.recordedBy.displayName },
    { label: t("signatures.approvedBy"), name: entry.approval?.by.displayName, date: day(entry.approval?.at) },
    cancels ? null : { label: t(expense ? "signatures.moneyReceivedBy" : "signatures.moneyGivenBy") },
  ];

  return {
    title: cancels
      ? t("finance.entries.detail.amountKind", { kind: amountKind(entry) })
      : t(expense ? "titles.expenseVoucher" : "titles.revenueVoucher"),
    number: entry.entryNumber,
    date: day(entry.economicDate),
    branch: context.branchName({ id: entry.branchId }),
    responsible: entry.recordedBy.displayName,
    notice: entryNotice(entry, context),
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t(expense ? "money.paidTo" : "money.receivedFrom"), value: entry.counterpartyName },
          { label: t("finance.entries.detail.category"), value: localizedLabel(entry.category, locale) },
          { label: t("finance.entries.detail.paymentMethod"), value: formatPaymentMethod(entry.paymentMethod, t) },
          { label: t("finance.entries.detail.paymentReference"), value: entry.paymentReference },
          ...(isFuelEntry(entry)
            ? [{ label: t("money.litres"), value: entry.litres === null ? null : formatLitres(entry.litres, locale) }]
            : []),
          ...linkFacts(entry, context),
        ],
      },
      {
        kind: "table",
        title: t("money.for"),
        columns: [
          { label: t("finance.entries.detail.description"), units: 5 },
          { label: t("finance.entries.detail.truck"), units: 4 },
          { label: t("finance.entries.detail.amount"), units: 3, numeric: true },
        ],
        rows:
          entry.postings.length > 1
            ? entry.postings.map((posting) => [
                entry.description ?? localizedLabel(entry.category, locale),
                posting.assetCode ?? t("finance.entries.detail.noTruck"),
                { text: money(posting.amountMinor), struck: over },
              ])
            : [
                [
                  entry.description ?? localizedLabel(entry.category, locale),
                  vehicle === "" ? t("finance.entries.detail.noTruck") : vehicle,
                  { text: money(entry.amountMinor), struck: over },
                ],
              ],
        totals,
      },
      { kind: "facts", facts: [{ label: t("amountInWords"), value: null, wide: true }] },
    ],
    signatures: over ? signedAlready(signatures) : signatures,
  };
}

function linkFacts({ links }: FinancialEntryDetail, { t, me }: PaperContext): PaperFact[] {
  const shown = visibleEntryLinks(links, me.enabledModules);
  return [
    ...(shown.workOrder
      ? [
          {
            label: t("stock.issue.workOrder"),
            value: `${recordNumberText(t, "work_order", links.workOrderNumber)} · ${links.workOrderDescription}`,
            wide: true,
          },
        ]
      : []),
    ...(shown.trip
      ? [{ label: t("money.linkedTo"), value: t("finance.entries.detail.tripLink", { number: links.activityNumber }), wide: true }]
      : []),
  ];
}

function entryNotice(entry: FinancialEntryDetail, { t, locale }: PaperContext): PaperNotice | undefined {
  const reason =
    entry.cancellation === null ? undefined : t("reason", { reason: cancellationReasonWords(entry.cancellation, t) });
  if (entry.reversesEntryId !== null) return { title: t("notice.entryCancels"), detail: reason };
  switch (entry.status) {
    case "SUBMITTED":
      return { title: t("notice.entryWaiting") };
    case "REJECTED":
      return {
        title: t("notice.entryRejected"),
        detail: sentences(
          entry.rejection?.by.displayName != null &&
            t("decidedBy", { name: entry.rejection.by.displayName, date: formatDate(entry.rejection.at, locale) }),
          entry.rejectedReason !== null && t("reason", { reason: entry.rejectedReason }),
        ),
      };
    case "REVERSED":
      return { title: t("notice.entryCancelled"), detail: reason };
    default:
      return undefined;
  }
}
