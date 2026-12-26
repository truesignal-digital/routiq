import { useTranslation } from "react-i18next";
import type { HistoryActor, TransferDispatchView, TransferOrderDetail } from "@routiq/contracts";
import { formatDateTime } from "@/lib/format.js";
import { unitWord } from "./unit-word.js";

interface HistoryLine {
  key: string;
  at: string;
  text: string;
  details: string[];
}

/** Everything that happened to one transfer, newest first. */
export function TransferHistory({ transfer }: { transfer: TransferOrderDetail }) {
  const { t } = useTranslation();
  const nameOf = (actor: HistoryActor) => actor.displayName ?? t("history.actor.unknown");
  const counted = (lines: TransferDispatchView["lines"]) =>
    lines.map(({ item, quantity, excessQuantity }) => {
      const words = { item: item.name, quantity, unit: unitWord(t, item.unit, quantity) };
      return excessQuantity === 0
        ? t("stock.transfers.history.moved", words)
        : t("stock.transfers.history.movedExcess", { ...words, excess: excessQuantity });
    });
  const { decision, dispatch, cancellation } = transfer;

  const lines: HistoryLine[] = [
    {
      key: "requested",
      at: transfer.createdAt,
      text: t("stock.transfers.history.requested", { name: nameOf(transfer.requester) }),
      details: transfer.lines.map(({ item, requestedQuantity }) =>
        t("stock.transfers.history.moved", {
          item: item.name,
          quantity: requestedQuantity,
          unit: unitWord(t, item.unit, requestedQuantity),
        }),
      ),
    },
    ...(decision === null
      ? []
      : [
          {
            key: "decided",
            at: decision.at,
            text: t(decision.approved ? "stock.transfers.history.approved" : "stock.transfers.history.rejected", {
              name: nameOf(decision.by),
            }),
            details: decision.note === null ? [] : [decision.note],
          },
        ]),
    ...(dispatch === null
      ? []
      : [
          {
            key: "dispatched",
            at: dispatch.at,
            text: t("stock.transfers.history.dispatched", { name: nameOf(dispatch.by) }),
            details: counted(dispatch.lines),
          },
        ]),
    ...transfer.confirmations.map((confirmation) => ({
      key: confirmation.id,
      at: confirmation.at,
      text: t("stock.transfers.history.confirmed", { name: nameOf(confirmation.by) }),
      details: counted(confirmation.lines),
    })),
    ...transfer.settlements.map((settlement) => ({
      key: settlement.id,
      at: settlement.at,
      text: t("stock.transfers.history.settled", { name: nameOf(settlement.by) }),
      details: [
        t("stock.transfers.history.settledLine", {
          item: settlement.item.name,
          quantity: settlement.quantity,
          unit: unitWord(t, settlement.item.unit, settlement.quantity),
          outcome: t(`stock.transfers.outcomes.${settlement.outcome}`),
        }),
        settlement.reason,
      ],
    })),
    ...(cancellation === null
      ? []
      : [
          {
            key: "cancelled",
            at: cancellation.at,
            text: t("stock.transfers.history.cancelled", { name: nameOf(cancellation.by) }),
            details: [cancellation.reason],
          },
        ]),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return (
    <ol data-slot="transfer-history" className="flex flex-col divide-y">
      {lines.map((line) => (
        <li key={line.key} className="flex flex-col gap-0.5 py-3 text-sm">
          <span className="font-medium">{line.text}</span>
          {line.details.map((detail, index) => (
            <span key={index} className="break-words text-foreground/80">
              {detail}
            </span>
          ))}
          <time dateTime={line.at} className="text-xs text-muted-foreground tabular-nums">
            {formatDateTime(line.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}
