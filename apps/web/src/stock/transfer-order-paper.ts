import type { HistoryActor, TransferOrderDetail } from "@routiq/contracts";
import { formatDate } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { sentences, signedAlready, type Paper, type PaperContext, type PaperNotice } from "@/print/paper.js";
import { quantityText } from "./quantity-text.js";

/** Travels with the items: the store that receives them writes what it counted. */
export function transferOrderPaper(transfer: TransferOrderDetail, context: PaperContext): Paper {
  const { t, locale } = context;
  const day = (value: string | null | undefined) => formatDate(value, locale) || null;
  const place = ({ store, branch }: TransferOrderDetail["source"]) => `${store.name}, ${branch.name}`;
  const { dispatch, decision, confirmations } = transfer;
  const over = transfer.status === "REJECTED" || transfer.status === "CANCELLED";
  const arrived = confirmations.length > 0;
  const received = confirmations[0];
  const signatures: Paper["signatures"] = [
    {
      label: t("signatures.approvedBy"),
      name: decision?.approved === true ? decision.by.displayName : null,
      date: decision?.approved === true ? day(decision.at) : null,
    },
    { label: t("signatures.dispatchedBy"), name: dispatch?.by.displayName, date: day(dispatch?.economicDate) },
    { label: t("signatures.receivedBy"), name: received?.by.displayName, date: day(received?.economicDate) },
  ];
  return {
    title: t("titles.transferOrder"),
    number: recordNumberText(t, "transfer_order", transfer.transferNumber),
    date: { label: t("date"), value: day(transfer.createdAt) },
    branch: transfer.source.branch.name,
    notice: transferNotice(transfer, context),
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t("stock.transfers.form.from"), value: place(transfer.source) },
          { label: t("stock.transfers.form.to"), value: place(transfer.destination) },
          { label: t("signatures.requestedBy"), value: transfer.requester.displayName, wide: true },
          { label: t("stock.issue.vehicle"), value: null },
          { label: t("trip.driver"), value: null },
        ],
      },
      {
        kind: "table",
        title: t("transfer.items"),
        byHand: !over && !arrived,
        columns: [
          { label: t("line"), units: 1 },
          { label: t("stock.transfers.lines.item"), units: 5 },
          { label: t("stock.transfers.lines.requested"), units: 2, numeric: true },
          { label: t("stock.transfers.lines.dispatched"), units: 2, numeric: true },
          { label: t("stock.transfers.lines.confirmed"), units: 2, numeric: true },
        ],
        rows: transfer.lines.map((line) => {
          const quantity = (count: number) => quantityText(t, line.item.unit, count);
          const beside = (label: string, count: number) =>
            count > 0 && t("stock.transfers.lines.phone", { label, quantity: quantity(count) });
          return [
            String(line.lineNo),
            line.item.name,
            { text: quantity(line.requestedQuantity), struck: over },
            line.dispatchedQuantity === null ? null : quantity(line.dispatchedQuantity),
            {
              text: arrived ? quantity(line.confirmedQuantity) : null,
              under: arrived
                ? sentences(
                    beside(t("stock.transfers.lines.inTransit"), line.inTransitQuantity),
                    beside(t("stock.transfers.lines.settled"), line.settledQuantity),
                  )
                : undefined,
            },
          ];
        }),
      },
    ],
    signatures: over ? signedAlready(signatures) : signatures,
  };
}

function transferNotice(transfer: TransferOrderDetail, { t, locale }: PaperContext): PaperNotice | undefined {
  const said = (event: { by: HistoryActor; at: string } | null, reason: string | null | undefined) =>
    sentences(
      event?.by.displayName == null
        ? undefined
        : t("decidedBy", { name: event.by.displayName, date: formatDate(event.at, locale) }),
      reason != null && t("reason", { reason }),
    );
  switch (transfer.status) {
    case "WAITING_APPROVAL":
      return { title: t("notice.transferWaiting") };
    case "REJECTED":
      return { title: t("notice.transferRejected"), detail: said(transfer.decision, transfer.decision?.note) };
    case "CANCELLED":
      return { title: t("notice.transferCancelled"), detail: said(transfer.cancellation, transfer.cancellation?.reason) };
    default:
      return undefined;
  }
}
