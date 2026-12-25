import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftRight, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { type TransferOrderListItem, type TransferOrderStatus } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableColumn, type DataTableFilter } from "@/components/data-table";
import { ErrorState, LoadingState } from "@/components/page";
import { PermissionDenied } from "@/components/permission-denied.js";
import { everyPage, exportDay } from "@/components/table-export";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { useBranchScope } from "@/shell/branch-scope.js";
import { canAskTransfer, canReadTransfers } from "./permissions.js";
import { TransferOrderForm } from "./TransferOrderForm.js";
import { TransferStatusBadge, transferStatusText } from "./TransferStatusBadge.js";
import { PageStart } from "./page-start.js";
import { useTransferOrders } from "./useTransferOrders.js";

function useTransferColumns(): DataTableColumn<TransferOrderListItem>[] {
  const { t } = useTranslation();
  const recordNumber = useRecordNumber();
  return useMemo<DataTableColumn<TransferOrderListItem>[]>(() => {
    const column = (id: string, meta: DataTableColumn<TransferOrderListItem>["meta"]) => {
      const header = t(`stock.transfers.columns.${id}`);
      return { id, header, meta: { ...meta, label: header } };
    };
    const route = (order: TransferOrderListItem) =>
      t("stock.transfers.route", { from: order.source.branch.name, to: order.destination.branch.name });
    const items = (order: TransferOrderListItem) =>
      t("stock.transfers.itemsLine", { count: order.lineCount, units: order.requestedUnits });
    const requested = (order: TransferOrderListItem) =>
      t("stock.transfers.requestedLine", {
        name: order.requester.displayName ?? t("history.actor.unknown"),
        date: formatDate(order.createdAt.slice(0, 10), undefined, "short"),
      });
    return [
      {
        ...column("number", {
          phone: "meta",
          phoneOrder: 1,
          exportValue: (order) => recordNumber("transfer_order", order.transferNumber),
        }),
        cell: ({ row }) => (
          <span className="font-medium tabular-nums">{recordNumber("transfer_order", row.original.transferNumber)}</span>
        ),
      },
      { ...column("route", {
          phone: "title",
          phoneText: route,
          exportValue: [
            { label: t("stock.transfers.columns.from"), value: (order) => order.source.branch.name },
            { label: t("stock.transfers.columns.to"), value: (order) => order.destination.branch.name },
          ],
        }), cell: ({ row }) => route(row.original) },
      { ...column("items", {
          phone: "meta",
          phoneText: items,
          exportValue: [
            { label: t("stock.transfers.columns.items"), value: (order) => order.lineCount },
            { label: t("stock.transfers.columns.units"), value: (order) => order.requestedUnits },
          ],
        }), cell: ({ row }) => items(row.original) },
      { ...column("requester", {
          phone: "hidden",
          exportValue: [
            { label: t("stock.transfers.columns.requester"), value: (order) => order.requester.displayName },
            { label: t("stock.transfers.columns.requestedAt"), value: (order) => exportDay(order.createdAt) },
          ],
        }), cell: ({ row }) => requested(row.original) },
      {
        ...column("status", { phone: "status", exportValue: (order) => transferStatusText(order, t) }),
        cell: ({ row }) => <TransferStatusBadge transfer={row.original} />,
      },
    ];
  }, [t, recordNumber]);
}

/** Stock › Transfer orders: every transfer that leaves or reaches the viewer's branches. */
export function TransfersTab() {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me !== undefined && !canReadTransfers(me.role)) {
    return (
      <PermissionDenied
        title={t("stock.page.tabs.transfers")}
        icon={<ArrowLeftRight className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  return <TransfersList />;
}

const FILTER_KEYS = ["status"] as const;
const STATUSES = ["WAITING_APPROVAL", "APPROVED", "IN_TRANSIT", "COMPLETE", "REJECTED", "CANCELLED"] as const satisfies readonly TransferOrderStatus[];

function TransfersList() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const [filterValues, setFilterValues] = useUrlFilters(FILTER_KEYS);
  const status = filterValues.status as TransferOrderStatus | undefined;
  const [asking, setAsking] = useState(false);
  const transfers = useTransferOrders({ status });
  const branches = transfers.data?.pages[0]?.companyBranches ?? [];
  const rows = transfers.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = useTransferColumns();
  // role-config: who starts one.
  const mayStart = canAskTransfer(me?.role) && branches.length > 1;
  // The empty list offers the start itself; one branch's empty list offers the other branches instead.
  const { scoped } = useBranchScope();
  const nothingYet = transfers.isSuccess && rows.length === 0 && status === undefined;
  const startsBelow = nothingYet && !scoped;
  const filters: DataTableFilter[] = [
    {
      columnId: "status",
      type: "select",
      placeholder: t("stock.transfers.columns.status"),
      options: STATUSES.map((value) => ({ value, label: t(`stock.transfers.filters.${value}`) })),
    },
  ];
  const open = (transferId: string) =>
    void navigate({ to: "/stock/transfers/$transferId", params: { transferId } });

  return (
    <>
      {mayStart && !startsBelow && (
        <PageStart>
          <Button type="button" onClick={() => setAsking(true)}>
            <Plus className="size-4" aria-hidden />
            {label("submit-transfer-order")}
          </Button>
        </PageStart>
      )}
      {canAskTransfer(me?.role) && branches.length === 1 && (
        <p className="mb-4 text-sm text-muted-foreground">{t("stock.transfers.oneBranch")}</p>
      )}
      <BranchScopeLine className="mb-4" count={transfers.isPending ? undefined : rows.length} hasMore={transfers.hasNextPage} />
      <div>
        {transfers.isError ? (
          <ErrorState
            message={t("stock.transfers.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void transfers.refetch()}
          />
        ) : (
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "number" }}
            onRowClick={(row) => open(row.id)}
            {...(!nothingYet && { filters, filterValues, onFilterChange: setFilterValues })}
            exportAs={{ fileName: t("dataTable.fileNames.transfers"), loadAll: () => everyPage(transfers) }}
            loadMore={{
              hasNextPage: transfers.hasNextPage,
              isFetching: transfers.isFetchingNextPage,
              onLoadMore: () => void transfers.fetchNextPage(),
            }}
            emptyState={
              transfers.isPending ? (
                <LoadingState label={t("stock.transfers.loading")} />
              ) : (
                <BranchScopedEmptyState
                  icon={<ArrowLeftRight className="size-7" aria-hidden />}
                  firstRun={{
                    message: t(status === undefined ? "stock.transfers.empty" : "stock.transfers.emptyFiltered"),
                    ...(status === undefined && mayStart
                      ? { action: { label: label("submit-transfer-order"), onClick: () => setAsking(true) } }
                      : {}),
                  }}
                />
              )
            }
          />
        )}
      </div>
      {asking && <TransferOrderForm branches={branches} onDone={open} onDismiss={() => setAsking(false)} />}
    </>
  );
}
