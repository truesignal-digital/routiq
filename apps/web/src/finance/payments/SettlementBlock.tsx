import { useState } from "react";
import { Banknote, Clock, User, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SettlementPaidBy, SettlementPayment, SettlementState } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import { formatDate, formatMoney, formatPaymentMethod } from "@/lib/format.js";
import { PrintButton } from "@/print/PrintButton.js";
import { cn } from "@/lib/utils.js";
import { CancelPaymentForm } from "./CancelPaymentForm.js";
import { PaymentForm } from "./PaymentForm.js";
import { owedSentence, partyName, payAction } from "./words.js";
import { paymentPapers } from "../papers.js";

const PAID_BY_ICON: Record<SettlementPaidBy, LucideIcon> = { CASH_DESK: Banknote, PERSON: User, NOT_PAID: Clock };

/**
 * Who paid for a repair, what was paid since and what is left (ADR-0019), on
 * the expense and on the repair. The person concerned reads it said to them.
 */
export function SettlementBlock({
  settlement,
  about,
  expense,
  payElsewhere = false,
}: {
  settlement: SettlementState;
  about?: string | undefined;
  /** The expense this block sits on, for a payment's printed copy. */
  expense?: { number: string; name: string } | undefined;
  /** The page or the panel already offers this payment as its main action. */
  payElsewhere?: boolean | undefined;
}) {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState<SettlementPayment>();
  const { owed, party, currency, paidBy } = settlement;
  const money = (minor: number) => formatMoney(minor, { currency, locale: i18n.language });
  const PaidBy = PAID_BY_ICON[paidBy];
  const cancellations = new Map(
    settlement.payments.flatMap((payment) =>
      payment.reversesPaymentId === null ? [] : [[payment.reversesPaymentId, payment] as const],
    ),
  );
  const payments = settlement.payments.filter((payment) => payment.reversesPaymentId === null);

  return (
    <div data-slot="settlement" className="flex flex-col gap-3 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {owed !== null ? (
          <StatusBadge tone="warning" className="h-auto py-1 whitespace-normal">
            {settlement.isYou && owed.kind !== "PAY"
              ? t(`finance.owed.toYou.${owed.kind}`, { amount: money(owed.amountMinor) })
              : settlement.canPay
                ? owedSentence(t, owed.kind, party, money(owed.amountMinor))
                : t(`finance.owed.left.${owed.kind}`, { amount: money(owed.amountMinor) })}
          </StatusBadge>
        ) : settlement.waitingMinor > 0 ? (
          <StatusBadge tone="info" icon={Clock}>
            {t("finance.owed.state.WAITING")}
          </StatusBadge>
        ) : settlement.costMinor === 0 && settlement.paidMinor === 0 ? (
          <StatusBadge>{t("finance.owed.state.NOTHING")}</StatusBadge>
        ) : (
          <StatusBadge tone="success">{t("finance.owed.state.SETTLED")}</StatusBadge>
        )}
        {owed !== null && settlement.canPay && !payElsewhere && (
          <Button type="button" variant="outline" onClick={() => setPaying(true)}>
            {payAction(t, owed.kind, money(owed.amountMinor))}
          </Button>
        )}
      </div>

      <p className="flex items-start gap-2">
        <PaidBy className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0">
          {t(`finance.owed.paidBy.${paidBy}`, {
            named: partyName(party) === undefined ? "no" : "yes",
            name: partyName(party) ?? "",
            amount: money(settlement.cashGivenMinor ?? 0),
          })}
        </span>
      </p>
      {settlement.paidOutMinor !== 0 && settlement.waitingMinor === 0 && (
        <p className="text-muted-foreground tabular-nums">
          {t("finance.owed.sum", { cost: money(settlement.settledCostMinor), paid: money(settlement.paidOutMinor) })}
        </p>
      )}

      {payments.length > 0 && (
        <ul className="divide-y border-t">
          {payments.map((payment) => {
            const cancellation = cancellations.get(payment.id);
            return (
              <li key={payment.id} className="flex flex-col gap-1 pt-2 not-last:pb-2">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0">
                    {t(payment.direction === "IN" ? "finance.payments.received" : "finance.payments.given", {
                      date: formatDate(payment.paidOn, i18n.language, "short"),
                      method: formatPaymentMethod(payment.method, t),
                    })}
                  </span>
                  <span
                    className={cn(
                      "font-medium whitespace-nowrap tabular-nums",
                      cancellation !== undefined && "text-muted-foreground line-through",
                    )}
                  >
                    {money(Math.abs(payment.amountMinor))}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {[
                    t("finance.payments.by", { name: payment.recordedBy.displayName ?? t("history.actor.unknown") }),
                    payment.reference,
                    payment.note,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {cancellation !== undefined && (
                  <p className="text-xs font-medium">
                    {t("finance.payments.cancelled", {
                      reason:
                        cancellation.reasonText ??
                        (cancellation.reasonCode === null ? "" : t(`reasonCodes.${cancellation.reasonCode}`)),
                    })}
                  </p>
                )}
                {payment.files.map((file) => (
                  <RecordFileRow
                    key={file.artifactId}
                    name={file.originalFileName ?? file.mimeType}
                    mimeType={file.mimeType}
                    downloadPath={`/v1/finance/payments/${payment.id}/files/${file.artifactId}/download-url`}
                  />
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <PrintButton
                    label={t("finance.payments.print")}
                    build={async (context) =>
                      (await paymentPapers()).paymentPaper(
                        { payment, settlement, cancellation, about: expense?.name ?? about, entryNumber: expense?.number },
                        context,
                      )
                    }
                  />
                  {cancellation === undefined && settlement.canCancelPayments && (
                    <Button type="button" variant="ghost" className="text-destructive" onClick={() => setCancelling(payment)}>
                      {label("reverse-payment")}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {paying && owed !== null && (
        <PaymentForm settlement={{ ...settlement, owed }} about={about} onDismiss={() => setPaying(false)} />
      )}
      {cancelling !== undefined && (
        <CancelPaymentForm payment={cancelling} currency={currency} onDismiss={() => setCancelling(undefined)} />
      )}
    </div>
  );
}
