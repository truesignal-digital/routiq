import type { SettlementPayment, SettlementState } from "@routiq/contracts";
import { formatDate, formatMoney, formatPaymentMethod } from "@/lib/format.js";
import { sentences, type Paper, type PaperContext } from "@/print/paper.js";
import { partyName } from "./words.js";

export interface PrintedPayment {
  payment: SettlementPayment;
  settlement: SettlementState;
  /** The payment that takes this one back, once it was cancelled. */
  cancellation: SettlementPayment | undefined;
  /** What the money was for, as the page it is printed from says it. */
  about: string | undefined;
  /** The expense it settles, when the page knows its number. */
  entryNumber: string | undefined;
}

/** Signed by both sides when money changes hands after an expense was recorded. */
export function paymentPaper(printed: PrintedPayment, context: PaperContext): Paper {
  const { payment, settlement, cancellation, about, entryNumber } = printed;
  const { t, locale } = context;
  const back = payment.direction === "IN";
  const day = (value: string) => formatDate(value, locale);
  const party = partyName(settlement.party);
  const cancelled = cancellation !== undefined;
  const amount = formatMoney(Math.abs(payment.amountMinor), { currency: settlement.currency, locale });
  return {
    title: t(back ? "titles.paymentBack" : "titles.payment"),
    number: undefined,
    date: day(payment.paidOn),
    branch: context.branchName({ id: settlement.branchId }),
    responsible: payment.recordedBy.displayName,
    notice:
      cancellation === undefined
        ? undefined
        : {
            title: t("notice.paymentCancelled"),
            detail: sentences(
              cancellation.recordedBy.displayName !== null &&
                t("decidedBy", { name: cancellation.recordedBy.displayName, date: day(cancellation.recordedAt) }),
              cancellation.reasonText !== null
                ? t("reason", { reason: cancellation.reasonText })
                : cancellation.reasonCode !== null &&
                    t("reason", { reason: t(`reasonCodes.${cancellation.reasonCode}`) }),
            ),
          },
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t(back ? "money.giver" : "money.beneficiary"), value: party },
          { label: t("money.expenseNumber"), value: entryNumber },
          { label: t("finance.payments.method"), value: formatPaymentMethod(payment.method, t) },
          { label: t("finance.payments.reference"), value: payment.reference },
        ],
      },
      {
        kind: "table",
        title: t("money.for"),
        columns: [
          { label: t("finance.entries.detail.description"), units: 9 },
          { label: t("finance.payments.amount"), units: 3, numeric: true },
        ],
        rows: [[{ text: about ?? null, under: payment.note }, { text: amount, struck: cancelled }]],
        totals: [{ label: t("stock.receive.total"), value: amount, strong: true, struck: cancelled }],
      },
      { kind: "facts", facts: [{ label: t("amountInWords"), value: null, wide: true }] },
    ],
    signatures: [
      cancelled ? null : { label: t("signatures.moneyGivenBy"), name: back ? party : null },
      cancelled ? null : { label: t("signatures.moneyReceivedBy"), name: back ? null : party },
      { label: t("signatures.recordedBy"), name: payment.recordedBy.displayName, date: day(payment.recordedAt) },
    ],
  };
}
