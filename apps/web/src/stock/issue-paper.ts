import type { StockIssueListItem, StockLedgerItem } from "@routiq/contracts";
import { formatDate } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import type { Paper, PaperContext } from "@/print/paper.js";
import { quantityText } from "./quantity-text.js";

type Issued = Pick<
  StockIssueListItem | StockLedgerItem,
  "movementNumber" | "recordedBy" | "item" | "quantity" | "returnedQuantity" | "economicDate" | "location" | "asset" | "workOrder"
>;

/**
 * Signed at the store's window when items leave it. It never carries the value,
 * even for someone who reads it: the person who signs for the items does not.
 */
function sheet(rows: readonly Issued[], number: string, date: string, context: PaperContext): Paper {
  const { t } = context;
  const [first] = rows;
  const stores = [...new Set(rows.map((row) => row.location.name))];
  const people = [...new Set(rows.flatMap((row) => row.recordedBy?.displayName ?? []))];
  const takenBack = rows.every((row) => (row.returnedQuantity ?? 0) >= -row.quantity);
  return {
    title: t("titles.stockIssue"),
    number,
    date,
    branch: context.branchName({ id: first?.location.branchId }),
    responsible: people.join(", ") || null,
    notice: takenBack ? { title: t("notice.issueReturned") } : undefined,
    blocks: [
      {
        kind: "facts",
        facts: [
          { label: t("stock.receipt.store"), value: stores.join(", ") },
          { label: t("stock.issue.vehicle"), value: first?.asset?.assetCode },
          {
            label: t("stock.issue.workOrder"),
            value: first?.workOrder == null ? null : recordNumberText(t, "work_order", first.workOrder.number),
          },
          { label: t("trip.driver"), value: null },
        ],
      },
      {
        kind: "table",
        title: t("stock.issued"),
        columns: [
          { label: t("stock.movement"), units: 2 },
          { label: t("date"), units: 2 },
          { label: t("stock.receive.part"), units: 5 },
          { label: t("stock.receive.quantity"), units: 3, numeric: true },
        ],
        rows: rows.map((row) => [
          `#${row.movementNumber}`,
          formatDate(row.economicDate, context.locale, "short"),
          row.item.name,
          {
            text: quantityText(t, row.item.unit, -row.quantity),
            under:
              (row.returnedQuantity ?? 0) > 0
                ? t("stock.returned", { quantity: quantityText(t, row.item.unit, row.returnedQuantity ?? 0) })
                : undefined,
          },
        ]),
      },
    ],
    signatures: [{ label: t("signatures.handedOverBy") }, null, { label: t("signatures.receivedBy") }],
  };
}

/** One issue, from the list of movements. */
export function issuePaper(issue: Issued, context: PaperContext): Paper {
  return sheet([issue], `#${issue.movementNumber}`, formatDate(issue.economicDate, context.locale), context);
}

/** Everything one work order took from the store, oldest first. */
export function workOrderIssuesPaper(issues: readonly Issued[], workOrderNumber: number | null, context: PaperContext): Paper {
  const rows = [...issues].sort((a, b) => a.movementNumber - b.movementNumber);
  const last = rows.at(-1);
  return sheet(
    rows,
    recordNumberText(context.t, "work_order", workOrderNumber),
    last === undefined ? "" : formatDate(last.economicDate, context.locale),
    context,
  );
}
