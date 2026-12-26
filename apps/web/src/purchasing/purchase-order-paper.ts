import type { HistoryActor, PurchaseDeliveryView, PurchaseOrderDetail } from "@routiq/contracts";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { sentences, signedAlready, type Paper, type PaperContext, type PaperNotice } from "@/print/paper.js";
import { quantityText } from "../stock/quantity-text.js";

/** "BC-0042", and from the second revision on "BC-0042 rév. 2", so two sheets of one order are never mixed up. */
export function orderNumberText(order: Pick<PurchaseOrderDetail, "orderNumber" | "revisionNo">, t: PaperContext["t"]): string {
  const number = recordNumberText(t, "purchase_order", order.orderNumber);
  return order.revisionNo > 1 ? t("order.revision", { number, revision: String(order.revisionNo) }) : number;
}

/** The order as the supplier gets it. */
export function purchaseOrderPaper(order: PurchaseOrderDetail, context: PaperContext): Paper {
  const { t, locale } = context;
  const day = (value: string | null | undefined) => formatDate(value, locale) || null;
  const money = (minor: number) => formatMoney(minor, { currency: order.currency, locale });
  const current = order.revisions.find((revision) => revision.revisionNo === order.revisionNo);
  const approved = order.status === "APPROVED" ? current : undefined;
  const over = order.status === "REJECTED" || order.status === "CANCELLED";
  const signatures: Paper["signatures"] = [
    { label: t("signatures.requestedBy"), name: order.requester.displayName, date: day(order.createdAt) },
    { label: t("signatures.approvedBy"), name: approved?.decidedBy?.displayName, date: day(approved?.decidedAt) },
    { label: t("signatures.supplier") },
  ];
  return {
    title: t("titles.purchaseOrder"),
    number: orderNumberText(order, t),
    date: { label: t("date"), value: day(current?.submittedAt ?? order.submittedAt) },
    branch: order.branch.name,
    notice: orderNotice(order, context),
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t("stock.orders.form.supplier"), value: order.supplier.name },
          { label: t("stock.orders.form.branch"), value: `${order.store.name}, ${order.branch.name}` },
          { label: t("order.deliveryDate"), value: null },
          { label: t("order.deliveryNote"), value: null },
        ],
      },
      {
        kind: "table",
        title: t("order.items"),
        columns: [
          { label: t("line"), units: 1 },
          { label: t("stock.orders.lines.item"), units: 4 },
          { label: t("stock.orders.lines.quantity"), units: 2, numeric: true },
          { label: t("stock.orders.lines.unitPrice"), units: 2, numeric: true },
          { label: t("stock.orders.lines.total"), units: 3, numeric: true },
        ],
        rows: order.lines.map((line) => [
          String(line.lineNo),
          line.item.name,
          quantityText(t, line.item.unit, line.quantity),
          money(line.unitPriceMinor),
          { text: money(line.totalMinor), struck: over },
        ]),
        totals: [{ label: t("stock.orders.form.total"), value: money(order.totalMinor), strong: true, struck: over }],
      },
    ],
    signatures: over ? signedAlready(signatures) : signatures,
  };
}

function orderNotice(order: PurchaseOrderDetail, { t, locale }: PaperContext): PaperNotice | undefined {
  const who = (actor: HistoryActor | null | undefined, at: string | null | undefined) =>
    actor?.displayName == null || at == null
      ? undefined
      : t("decidedBy", { name: actor.displayName, date: formatDate(at, locale) });
  const why = (reason: string | null | undefined) => (reason == null ? undefined : t("reason", { reason }));
  switch (order.status) {
    case "WAITING_APPROVAL":
      return { title: t("notice.orderWaiting") };
    case "REJECTED": {
      const refused = order.revisions.find((revision) => revision.revisionNo === order.revisionNo);
      return {
        title: t("notice.orderRejected"),
        detail: sentences(who(refused?.decidedBy, refused?.decidedAt), why(refused?.rejectedReason)),
      };
    }
    case "CANCELLED":
      return {
        title: t("notice.orderCancelled"),
        detail: sentences(who(order.cancellation?.by, order.cancellation?.at), why(order.cancellation?.reason)),
      };
    default:
      return undefined;
  }
}

/** What one delivery against an order put in the store, and what was not accepted: one sheet for the whole delivery. */
export function deliveryPaper(order: PurchaseOrderDetail, delivery: PurchaseDeliveryView, { t, locale }: PaperContext): Paper {
  const oldestFirst = [...order.deliveries].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  const rank = oldestFirst.findIndex((other) => other.id === delivery.id) + 1;
  const number = recordNumberText(t, "purchase_order", order.orderNumber);
  // The read gives the goods in no order; the store checks them against the order's own lines.
  const place = (itemId: string) => {
    const line = order.lines.findIndex((ordered) => ordered.item.id === itemId);
    return line === -1 ? order.lines.length : line;
  };
  const inOrder = <Goods extends { item: { id: string } }>(goods: readonly Goods[]) =>
    [...goods].sort((a, b) => place(a.item.id) - place(b.item.id));
  return {
    title: t("titles.stockReceipt"),
    number: t("stock.ofOrder", { order: number, rank: String(rank) }),
    date: { label: t("stock.receive.date"), value: formatDate(delivery.economicDate, locale) },
    branch: order.branch.name,
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t("stock.orders.form.supplier"), value: order.supplier.name },
          { label: t("stock.receipt.store"), value: order.store.name },
          { label: t("stock.receipt.order"), value: number },
          { label: t("order.deliveryNote"), value: delivery.deliveryNoteNumber },
        ],
      },
      ...(delivery.accepted.length === 0
        ? []
        : [
            {
              kind: "table" as const,
              title: t("stock.accepted"),
              columns: [
                { label: t("line"), units: 1 as const },
                { label: t("stock.orders.lines.item"), units: 8 as const },
                { label: t("stock.orders.lines.received"), units: 3 as const, numeric: true },
              ],
              rows: inOrder(delivery.accepted).map((line, index) => [
                String(index + 1),
                line.item.name,
                quantityText(t, line.item.unit, line.quantity),
              ]),
              totals: [
                {
                  label: t("stock.deliveryValue"),
                  value: formatMoney(delivery.valueMinor, { currency: order.currency, locale }),
                  strong: true,
                },
              ],
            },
          ]),
      ...(delivery.refused.length === 0
        ? []
        : [
            {
              kind: "table" as const,
              title: t("stock.refused"),
              columns: [
                { label: t("line"), units: 1 as const },
                { label: t("stock.orders.lines.item"), units: 5 as const },
                { label: t("stock.why"), units: 3 as const },
                { label: t("stock.orders.lines.quantity"), units: 3 as const, numeric: true },
              ],
              rows: inOrder(delivery.refused).map((line, index) => [
                String(index + 1),
                line.item.name,
                t(`stock.orders.refusal.${line.reason}`),
                quantityText(t, line.item.unit, line.quantity),
              ]),
            },
          ]),
    ],
    signatures: [
      { label: t("signatures.deliveredBy") },
      {
        label: t("signatures.receivedBy"),
        name: delivery.receivedBy.displayName,
        date: formatDate(delivery.economicDate, locale),
      },
      { label: t("signatures.checkedBy") },
    ],
  };
}
