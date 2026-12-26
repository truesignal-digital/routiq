import type { StockMovementDetail } from "@routiq/contracts";
import { formatDate, formatMoney, formatPaymentMethod } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { sentences, type Paper, type PaperBlock, type PaperContext, type PaperNotice } from "@/print/paper.js";
import { quantityText } from "./quantity-text.js";

/** What came into the store in one receipt: prices only for whoever the read sends them to. */
export function receiptPaper(receipt: StockMovementDetail, context: PaperContext): Paper {
  const { t, locale } = context;
  const day = (value: string | null) => formatDate(value, locale) || null;
  const money = (minor: number) => formatMoney(minor, { currency: receipt.currency, locale });
  const { unitPriceMinor, valueMinor, opening, entry } = receipt;
  const priced = unitPriceMinor !== null && valueMinor !== null;
  const cancels = receipt.kind === "RECEIPT_REVERSAL";
  const cancelled = receipt.reversedByMovementId !== null;
  return {
    title: cancels ? t("stock.receipt.reversalTitle") : opening ? t("stock.opening.title") : t("titles.stockReceipt"),
    number: `#${receipt.movementNumber}`,
    date: { label: opening ? t("stock.opening.date") : t("stock.receive.date"), value: day(receipt.economicDate) },
    branch: context.branchName({ id: receipt.location.branchId }),
    notice: receiptNotice(receipt, context),
    blocks: [
      {
        kind: "facts",
        facts: [
          ...(opening ? [] : [{ label: t("stock.receive.supplier"), value: receipt.supplierName }]),
          { label: t("stock.receipt.store"), value: receipt.location.name },
          ...(receipt.purchaseOrder === null
            ? []
            : [
                {
                  label: t("stock.receipt.order"),
                  value: recordNumberText(t, "purchase_order", receipt.purchaseOrder.orderNumber),
                },
              ]),
          ...(entry === null || receipt.purchaseOrder !== null
            ? []
            : [
                { label: t("money.expenseNumber"), value: entry.entryNumber },
                { label: t("stock.receive.paymentMethod"), value: formatPaymentMethod(entry.paymentMethod, t) },
              ]),
          ...(opening || cancels ? [] : [{ label: t("order.deliveryNote"), value: null }]),
        ],
      },
      {
        kind: "table",
        title: t("stock.accepted"),
        columns: priced
          ? [
              { label: t("line"), units: 1 },
              { label: t("stock.receive.part"), units: 4 },
              { label: t("stock.receive.quantity"), units: 2, numeric: true },
              { label: t("stock.receive.unitPrice"), units: 2, numeric: true },
              { label: t("stock.receive.total"), units: 3, numeric: true },
            ]
          : [
              { label: t("line"), units: 1 },
              { label: t("stock.receive.part"), units: 8 },
              { label: t("stock.receive.quantity"), units: 3, numeric: true },
            ],
        rows: [
          [
            "1",
            receipt.item.name,
            { text: quantityText(t, receipt.item.unit, Math.abs(receipt.quantity)), struck: cancelled },
            ...(priced ? [money(unitPriceMinor), { text: money(Math.abs(valueMinor)), struck: cancelled }] : []),
          ],
        ],
        totals: priced ? [{ label: t("stock.receive.total"), value: money(Math.abs(valueMinor)), strong: true, struck: cancelled }] : undefined,
        note: opening ? t("stock.opening.noMoney") : undefined,
      },
      ...warrantyBlock(receipt, context),
    ],
    signatures: cancelled
      ? [null, null, null]
      : opening
      ? [{ label: t("signatures.countedBy") }, null, { label: t("signatures.checkedBy") }]
      : [
          { label: t("signatures.deliveredBy") },
          { label: t("signatures.receivedBy") },
          { label: t("signatures.checkedBy") },
        ],
  };
}

function warrantyBlock(receipt: StockMovementDetail, { t, locale }: PaperContext): PaperBlock[] {
  const { warrantyStartDate, warrantyEndDate, warrantyKmLimit } = receipt;
  if (warrantyStartDate === null && warrantyEndDate === null && warrantyKmLimit === null) return [];
  return [
    {
      kind: "facts",
      title: t("stock.receipt.warranty"),
      facts: [
        { label: t("stock.receive.warrantyStart"), value: formatDate(warrantyStartDate, locale) },
        { label: t("stock.receive.warrantyEnd"), value: formatDate(warrantyEndDate, locale) },
        ...(warrantyKmLimit === null
          ? []
          : [{ label: t("stock.receive.warrantyKm"), value: t("stock.receipt.kmLimit", { km: warrantyKmLimit }) }]),
      ],
    },
  ];
}

function receiptNotice(receipt: StockMovementDetail, { t }: PaperContext): PaperNotice | undefined {
  if (receipt.kind === "RECEIPT_REVERSAL") {
    return {
      title: t("notice.receiptReversal"),
      detail: sentences(
        receipt.reasonText !== null
          ? t("reason", { reason: receipt.reasonText })
          : receipt.reasonCode !== null && t("reason", { reason: t(`reasonCodes.${receipt.reasonCode}`) }),
      ),
    };
  }
  return receipt.reversedByMovementId === null ? undefined : { title: t("notice.receiptCancelled") };
}
