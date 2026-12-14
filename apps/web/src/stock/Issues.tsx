import { useMemo, useState } from "react";
import { PackageMinus, PackageOpen, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InventoryUnit, StockIssueListItem, StockMovementListItem } from "@routiq/contracts";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableColumn, type DataTableRowAction } from "@/components/data-table.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { StatusBadge } from "@/components/status-badge.js";
import { Button } from "@/components/ui/button";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { useMeContext } from "../auth/me.js";
import { canIssueStock, canSeeStockValue } from "./permissions.js";
import { remainingOf, ReturnPartsForm, type ReturnableIssue } from "./ReturnPartsForm.js";
import { usePartMovements, useWorkOrderIssues } from "./useStockMovements.js";

type MovementRow = Pick<
  StockMovementListItem,
  "id" | "kind" | "quantity" | "returnedQuantity" | "flags" | "asset" | "workOrder"
>;

/** An issue's state: issued, partly or wholly returned; or the return row itself. */
function IssueStatus({ row }: { row: MovementRow }) {
  const { t } = useTranslation();
  const negative = row.flags.includes("NEGATIVE_BALANCE") && (
    <StatusBadge tone="warning">{t("stock.receipts.status.negative")}</StatusBadge>
  );
  if (row.kind === "RETURN") {
    return (
      <span className="flex flex-wrap gap-1">
        <StatusBadge tone="neutral" icon={null}>
          {t("stock.issues.status.return")}
        </StatusBadge>
      </span>
    );
  }
  const returned = row.returnedQuantity ?? 0;
  const issued = -row.quantity;
  return (
    <span className="flex flex-wrap gap-1">
      {returned === 0 ? (
        <StatusBadge tone="success">{t("stock.issues.status.issued")}</StatusBadge>
      ) : returned >= issued ? (
        <StatusBadge tone="neutral" icon={null}>
          {t("stock.issues.status.allReturned")}
        </StatusBadge>
      ) : (
        <StatusBadge tone="info">{t("stock.issues.status.partlyReturned", { returned })}</StatusBadge>
      )}
      {negative}
    </span>
  );
}

/** The vehicle a movement went to, in words. */
function vehicleText(row: Pick<MovementRow, "asset">): string | null {
  return row.asset === null ? null : row.asset.assetCode;
}

/** The issue as the return form needs it. */
export function toReturnable(
  row: MovementRow,
  item: { id: string; name: string; unit: InventoryUnit },
  target: string,
): ReturnableIssue {
  return { id: row.id, item, issued: -row.quantity, returned: row.returnedQuantity ?? 0, target };
}

function useIssueColumns(showValue: boolean): DataTableColumn<StockMovementListItem>[] {
  const { t } = useTranslation();
  return useMemo<DataTableColumn<StockMovementListItem>[]>(
    () => [
      {
        id: "date",
        header: t("stock.issues.columns.date"),
        meta: { phone: "title", label: t("stock.issues.columns.date") },
        cell: ({ row }) => <span className="font-medium">{formatDate(row.original.economicDate, undefined, "short")}</span>,
      },
      {
        id: "vehicle",
        header: t("stock.issues.columns.vehicle"),
        meta: { phone: "meta", label: t("stock.issues.columns.vehicle"), phoneText: (item) => vehicleText(item) },
        cell: ({ row }) => vehicleText(row.original),
      },
      {
        id: "workOrder",
        header: t("stock.issues.columns.workOrder"),
        meta: {
          phone: "meta",
          label: t("stock.issues.columns.workOrder"),
          phoneText: (item) => (item.workOrder === null ? null : recordNumberText(t, "work_order", item.workOrder.number)),
        },
        cell: ({ row }) =>
          row.original.workOrder === null ? (
            <span className="text-muted-foreground">{t("stock.issues.direct")}</span>
          ) : (
            <span className="whitespace-nowrap tabular-nums">
              {recordNumberText(t, "work_order", row.original.workOrder.number)}
            </span>
          ),
      },
      {
        id: "quantity",
        header: t("stock.issues.columns.quantity"),
        meta: {
          phone: "meta",
          label: t("stock.issues.columns.quantity"),
          phoneText: (item) =>
            item.kind === "RETURN"
              ? t("stock.issues.backLine", { quantity: item.quantity })
              : t("stock.issues.outLine", { quantity: -item.quantity }),
        },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.kind === "RETURN"
              ? t("stock.issues.backLine", { quantity: row.original.quantity })
              : t("stock.issues.outLine", { quantity: -row.original.quantity })}
          </span>
        ),
      },
      // role-config: the Technicien issues by count; the value is not theirs (Proposed 2).
      ...(showValue
        ? [
            {
              id: "value",
              header: t("stock.issues.columns.value"),
              meta: {
                phone: "value" as const,
                label: t("stock.issues.columns.value"),
                phoneText: (item: StockMovementListItem) =>
                  item.valueMinor === null ? null : formatMoney(Math.abs(item.valueMinor)),
              },
              cell: ({ row }: { row: { original: StockMovementListItem } }) =>
                row.original.valueMinor === null ? null : (
                  <span className="tabular-nums">{formatMoney(Math.abs(row.original.valueMinor))}</span>
                ),
            } satisfies DataTableColumn<StockMovementListItem>,
          ]
        : []),
      {
        id: "status",
        header: t("stock.issues.columns.status"),
        meta: { phone: "status", label: t("stock.issues.columns.status") },
        cell: ({ row }) => <IssueStatus row={row.original} />,
      },
    ],
    [t, showValue],
  );
}

/**
 * A part's Issues history (#758): every issue of the part, newest first, with
 * the vehicle, the work order, how many left and how many came back; each
 * return has its own row. The workshop returns parts of an issue from its
 * row's menu.
 */
export function PartIssues({ item }: { item: { id: string; name: string; unit: InventoryUnit } }) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  // role-config: who returns parts and who sees what they cost.
  const canReturn = canIssueStock(me?.role);
  const columns = useIssueColumns(canSeeStockValue(me?.role));
  const movements = usePartMovements(item.id, "ISSUES");
  const rows = movements.data?.pages.flatMap((page) => page.items) ?? [];
  const [returning, setReturning] = useState<ReturnableIssue | undefined>(undefined);

  const rowActions = (row: StockMovementListItem): DataTableRowAction<StockMovementListItem>[] =>
    canReturn && row.kind === "ISSUE" && remainingOf({ issued: -row.quantity, returned: row.returnedQuantity ?? 0 }) > 0
      ? [
          {
            key: "return",
            label: label("return-stock"),
            icon: Undo2,
            onSelect: () => setReturning(toReturnable(row, item, vehicleText(row) ?? item.name)),
          },
        ]
      : [];

  return (
    <section data-slot="part-issues" aria-labelledby="part-issues-title" className="flex flex-col gap-3">
      <h2 id="part-issues-title" className="text-base font-semibold">
        {t("stock.issues.title")}
      </h2>
      {movements.isError ? (
        <ErrorState
          message={t("stock.issues.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void movements.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "date" }}
          rowActions={rowActions}
          loadMore={{
            hasNextPage: movements.hasNextPage,
            isFetching: movements.isFetchingNextPage,
            onLoadMore: () => void movements.fetchNextPage(),
          }}
          emptyState={
            movements.isPending ? (
              <LoadingState label={t("stock.issues.loading")} />
            ) : (
              <EmptyState
                icon={<PackageOpen className="size-7" aria-hidden />}
                message={t("stock.issues.empty", { part: item.name })}
              />
            )
          }
        />
      )}
      {returning !== undefined && (
        <ReturnPartsForm key={returning.id} issue={returning} onDismiss={() => setReturning(undefined)} />
      )}
    </section>
  );
}

export interface WorkOrderPartsProps {
  workOrder: { id: string; number: number | null; open: boolean };
  /** Opens the issue form on the work order; absent when the viewer may not issue. */
  onIssue?: (() => void) | undefined;
  /** Opens the return form for one issue; absent when the viewer may not return. */
  onReturn?: ((issue: ReturnableIssue) => void) | undefined;
}

/**
 * "Parts from the store" on a work order (#758): what the work order took
 * from the store, how many came back, and, while the work is in progress,
 * Issue parts. Each line returns its parts that were not fitted.
 */
export function WorkOrderParts({ workOrder, onIssue, onReturn }: WorkOrderPartsProps) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const showValue = canSeeStockValue(me?.role);
  const issues = useWorkOrderIssues(workOrder.id);
  const rows: StockIssueListItem[] = issues.data?.items ?? [];
  const target = recordNumberText(t, "work_order", workOrder.number);

  return (
    <div data-slot="work-order-parts" className="flex flex-col gap-3">
      {issues.isError ? (
        <ErrorState
          message={t("stock.issues.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void issues.refetch()}
        />
      ) : issues.isPending ? (
        <LoadingState label={t("stock.issues.loading")} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("stock.issues.noneOnWorkOrder")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {rows.map((row) => {
            const returnable = toReturnable(row, row.item, target);
            const remaining = remainingOf(returnable);
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="font-medium">{row.item.name}</span>
                  <span className="block text-muted-foreground">
                    {t(returnable.returned > 0 ? "stock.issues.lineSummaryReturned" : "stock.issues.lineSummary", {
                      quantity: returnable.issued,
                      unit: t(`stock.units.${row.item.unit}`),
                      date: formatDate(row.economicDate, undefined, "short"),
                      returned: returnable.returned,
                    })}
                  </span>
                </span>
                {showValue && row.valueMinor !== null && (
                  <span className="tabular-nums">{formatMoney(Math.abs(row.valueMinor))}</span>
                )}
                {onReturn !== undefined && remaining > 0 && (
                  <Button type="button" variant="outline" onClick={() => onReturn(returnable)}>
                    <Undo2 className="size-4" aria-hidden />
                    {label("return-stock")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {workOrder.open && onIssue !== undefined && (
        <div>
          <Button type="button" variant="outline" onClick={onIssue}>
            <PackageMinus className="size-4" aria-hidden />
            {label("issue-stock")}
          </Button>
        </div>
      )}
    </div>
  );
}
