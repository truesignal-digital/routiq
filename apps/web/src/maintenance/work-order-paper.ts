import type { WorkOrderDetail } from "@routiq/contracts";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { sentences, signedAlready, type Paper, type PaperBlock, type PaperCell, type PaperContext, type PaperNotice } from "@/print/paper.js";
import { personOnRepair } from "./repair-progress.js";

/** Which costs the reader may see, as the panel that prints it decided. */
export interface WorkOrderPaperMoney {
  estimate: boolean;
  actual: boolean;
}

/** Goes to the workshop with the vehicle, and comes back saying what was done. */
export function workOrderPaper(order: WorkOrderDetail, shown: WorkOrderPaperMoney, context: PaperContext): Paper {
  const { t, locale } = context;
  const day = (value: string | null | undefined) => formatDate(value, locale) || null;
  const money = (minor: number) => formatMoney(minor, { currency: order.currency, locale });
  const over = order.status === "REJECTED" || order.status === "CANCELLED";
  const done = order.completedAt !== null;
  const approval = order.chronologie.findLast((event) => event.kind === "work_order.approved");
  const worker = personOnRepair(order);
  const { asset } = order;
  const signatures: Paper["signatures"] = [
    { label: t("signatures.plannedBy"), name: order.createdBy.displayName, date: day(order.createdAt) },
    { label: t("signatures.approvedBy"), name: approval?.actor.displayName, date: day(approval?.occurredAt) },
    { label: t("signatures.workDoneBy"), name: done ? worker?.displayName : null, date: day(order.completedAt) },
  ];
  return {
    title: t("titles.workOrder"),
    number: recordNumberText(t, "work_order", order.number),
    date: day(order.createdAt),
    branch: order.branch.name,
    responsible: worker?.displayName ?? null,
    notice: workOrderNotice(order, context),
    blocks: [
      {
        kind: "facts",
        facts: [
          {
            label: t("maintenance.fields.asset"),
            value: [asset.assetCode, asset.registrationNumber].filter((part, index, all) => part && all.indexOf(part) === index).join(" · "),
          },
          ...(order.issue === null
            ? []
            : [{ label: t("maintenance.fields.issue"), value: recordNumberText(t, "issue", order.issue.number) }]),
          ...(shown.estimate
            ? [
                {
                  label: t("vehicle.panel.expectedCost"),
                  value: order.expectedCostMinor === null ? null : money(order.expectedCostMinor),
                  // What was already spent on it stays in the books, so only this one is struck.
                  struck: over,
                },
              ]
            : []),
          ...(shown.actual && done
            ? [
                {
                  label: t("vehicle.panel.actualCost"),
                  value:
                    order.actualCostMinor === null || (order.costOutcome === "INVOICE_PENDING" && order.actualCostMinor === 0)
                      ? null
                      : money(order.actualCostMinor),
                },
              ]
            : []),
        ],
      },
      { kind: "text", title: t("work.job"), text: order.description },
      ...(over && order.summary === null
        ? []
        : [{ kind: "text" as const, title: t("vehicle.panel.whatWasDone"), text: order.summary, lines: 5 }]),
      ...(done || over
        ? []
        : [
            {
              kind: "table" as const,
              title: t("work.partsUsed"),
              columns: [
                { label: t("line"), units: 1 as const },
                { label: t("work.part"), units: 8 as const },
                { label: t("stock.receive.quantity"), units: 3 as const, numeric: true },
              ],
              rows: [],
              blankRows: 5,
            },
          ]),
      ...costBlock(order, context, money),
    ],
    // A finished repair nobody had to approve asks for no approval afterwards.
    signatures: over || order.status === "COMPLETED" ? signedAlready(signatures) : signatures,
  };
}

function costBlock(order: WorkOrderDetail, { t, locale }: PaperContext, money: (minor: number) => string): PaperBlock[] {
  const { costLines, pendingCostLines, refusedCostLines, otherBranchesCostMinor } = order;
  // Null when the person may not see what repairs cost: the paper says nothing of it either.
  if (costLines === null) return [];
  const line = (
    cost: { economicDate: string; entryNumber: string; description: string | null; amountMinor: number },
    said?: { under: string; struck: boolean },
  ): (string | PaperCell | null)[] => [
    formatDate(cost.economicDate, locale, "short"),
    { text: cost.description ?? cost.entryNumber, under: said?.under },
    { text: money(cost.amountMinor), struck: said?.struck },
  ];
  const elsewhere = otherBranchesCostMinor ?? 0;
  const rows = [
    ...costLines.map((cost) => line(cost)),
    ...(pendingCostLines ?? []).map((cost) => line(cost, { under: t("work.costToApprove"), struck: false })),
    ...(refusedCostLines ?? []).map((cost) => line(cost, { under: t("work.costRejected"), struck: true })),
    ...(elsewhere === 0 ? [] : [[null, t("maintenance.detail.otherBranchesCost"), money(elsewhere)]]),
  ];
  if (rows.length === 0) return [];
  // What waits for approval is in the actual cost too (#81, #612), here as on the screen.
  const total = [...costLines, ...(pendingCostLines ?? [])].reduce((sum, cost) => sum + cost.amountMinor, elsewhere);
  return [
    {
      kind: "table",
      title: t("vehicle.panel.costs"),
      columns: [
        { label: t("date"), units: 2 },
        { label: t("money.for"), units: 7 },
        { label: t("finance.entries.detail.amount"), units: 3, numeric: true },
      ],
      rows,
      totals: [{ label: t("stock.receive.total"), value: money(total), strong: true }],
    },
  ];
}

function workOrderNotice(order: WorkOrderDetail, { t, locale }: PaperContext): PaperNotice | undefined {
  const said = (name: string | null | undefined, at: string | null | undefined, reason: string | null | undefined) =>
    sentences(
      name != null && at != null && t("decidedBy", { name, date: formatDate(at, locale) }),
      reason != null && t("reason", { reason }),
    );
  switch (order.status) {
    case "SUBMITTED":
      return { title: t("notice.workWaiting") };
    case "COMPLETION_SUBMITTED":
      return { title: t("notice.workDoneWaiting") };
    case "REJECTED":
      return {
        title: t("notice.workRejected"),
        detail: said(order.rejectedBy?.displayName, order.rejectedAt, order.rejectReason),
      };
    case "CANCELLED": {
      const cancelled = order.chronologie.findLast((event) => event.kind === "work_order.cancelled");
      return {
        title: t("notice.workCancelled"),
        detail: said(cancelled?.actor.displayName, order.cancelledAt, order.cancelReason),
      };
    }
    default:
      return order.sentBack?.open === true
        ? {
            title: t("notice.workSentBack"),
            detail: said(order.sentBack.by.displayName, order.sentBack.at, order.sentBack.reason),
          }
        : undefined;
  }
}
