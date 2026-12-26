import { useTranslation } from "react-i18next";
import type { HistoryActor, PurchaseOrderDetail, PurchaseOrderRevisionView } from "@routiq/contracts";
import { formatDateTime, formatMoney } from "@/lib/format.js";

interface HistoryLine {
  key: string;
  at: string;
  text: string;
  detail: string | null;
}

/**
 * Everything decided about one order, newest first: each version sent, who
 * approved or rejected it and why, each delivery, and the cancellation. A Director's approval
 * of their own order says so (ADR-0017).
 */
export function PurchaseOrderHistory({ order }: { order: PurchaseOrderDetail }) {
  const { t } = useTranslation();
  const nameOf = (actor: HistoryActor | null) => actor?.displayName ?? t("history.actor.unknown");

  const decision = (revision: PurchaseOrderRevisionView): HistoryLine[] => {
    if (revision.decidedAt === null || revision.decidedBy === null) return [];
    const words =
      revision.state === "REJECTED" ? "rejected" : revision.decisionKind === "SELF_APPROVED" ? "selfApproved" : "approved";
    return [
      {
        key: `${revision.id}-decided`,
        at: revision.decidedAt,
        text: t(`stock.orders.history.${words}`, { version: revision.revisionNo, name: nameOf(revision.decidedBy) }),
        detail: revision.rejectedReason ?? revision.decisionNote,
      },
    ];
  };
  const lines: HistoryLine[] = [
    ...(order.cancellation === null
      ? []
      : [
          {
            key: "cancelled",
            at: order.cancellation.at,
            text: t("stock.orders.history.cancelled", { name: nameOf(order.cancellation.by) }),
            detail: order.cancellation.reason,
          },
        ]),
    ...order.deliveries.map((delivery) => ({
      key: delivery.id,
      at: delivery.receivedAt,
      text: t("stock.orders.history.received", { name: nameOf(delivery.receivedBy) }),
      detail: [...delivery.accepted, ...delivery.refused.map((line) => ({ ...line, refused: true }))]
        .map((line) => {
          const text = t("stock.orders.history.receivedLine", { item: line.item.name, quantity: line.quantity });
          return "refused" in line ? t("stock.orders.history.refusedLine", { line: text }) : text;
        })
        .join(", "),
    })),
    ...order.revisions.flatMap((revision) => [
      ...decision(revision),
      {
        key: `${revision.id}-submitted`,
        at: revision.submittedAt,
        text: t("stock.orders.history.submitted", {
          version: revision.revisionNo,
          name: nameOf(revision.submittedBy),
        }),
        detail: `${revision.supplierName} · ${formatMoney(revision.totalMinor, { currency: order.currency })}`,
      },
    ]),
  ];

  return (
    <ol data-slot="order-history" className="flex flex-col divide-y">
      {lines.map((line) => (
        <li key={line.key} className="flex flex-col gap-0.5 py-3 text-sm">
          <span className="font-medium">{line.text}</span>
          {line.detail !== null && <span className="break-words text-foreground/80">{line.detail}</span>}
          <time dateTime={line.at} className="text-xs text-muted-foreground tabular-nums">
            {formatDateTime(line.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}
