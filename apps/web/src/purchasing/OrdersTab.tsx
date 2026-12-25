import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Plus, ShoppingCart } from "lucide-react";
import { useTranslation } from "react-i18next";
import { type PurchaseOrderListItem, type PurchaseOrderStatus } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableColumn, type DataTableFilter } from "@/components/data-table";
import { ErrorState, LoadingState } from "@/components/page";
import { PermissionDenied } from "@/components/permission-denied.js";
import { everyPage, exportDay } from "@/components/table-export";
import { Button } from "@/components/ui/button";
import { formatDate, formatMoney } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { useBranchScope } from "@/shell/branch-scope.js";
import { PageStart } from "@/stock/page-start.js";
import { canReadPurchaseOrders } from "@/stock/permissions.js";
import { canOrder } from "./permissions.js";
import { PurchaseOrderForm } from "./PurchaseOrderForm.js";
import { orderStatusKey, PurchaseOrderStatusBadge } from "./PurchaseOrderStatusBadge.js";
import { usePurchaseOrders } from "./usePurchaseOrders.js";

function useOrderColumns(): DataTableColumn<PurchaseOrderListItem>[] {
  const { t } = useTranslation();
  const recordNumber = useRecordNumber();
  return useMemo<DataTableColumn<PurchaseOrderListItem>[]>(() => {
    const column = (id: string, meta: DataTableColumn<PurchaseOrderListItem>["meta"]) => {
      const header = t(`stock.orders.columns.${id}`);
      return { id, header, meta: { ...meta, label: header } };
    };
    const store = (order: PurchaseOrderListItem) =>
      t("stock.orders.storeLine", { store: order.store.name, branch: order.branch.name });
    const total = (order: PurchaseOrderListItem) => formatMoney(order.totalMinor, { currency: order.currency });
    const requested = (order: PurchaseOrderListItem) =>
      t("stock.orders.requestedLine", {
        name: order.requester.displayName ?? t("history.actor.unknown"),
        date: formatDate(order.createdAt.slice(0, 10), undefined, "short"),
      });
    return [
      {
        ...column("number", {
          phone: "meta",
          phoneOrder: 1,
          exportValue: (order) => recordNumber("purchase_order", order.orderNumber),
        }),
        cell: ({ row }) => (
          <span className="font-medium tabular-nums">{recordNumber("purchase_order", row.original.orderNumber)}</span>
        ),
      },
      {
        ...column("supplier", {
          phone: "title",
          phoneText: (order) => order.supplier.name,
          exportValue: (order) => order.supplier.name,
        }),
        cell: ({ row }) => row.original.supplier.name,
      },
      { ...column("store", {
          phone: "meta",
          phoneText: store,
          exportValue: [
            { label: t("stock.orders.columns.store"), value: (order) => order.store.name },
            { label: t("stock.orders.columns.branch"), value: (order) => order.branch.name },
          ],
        }), cell: ({ row }) => store(row.original) },
      {
        ...column("total", { phone: "meta", align: "right", phoneText: total, exportValue: (order) => order.totalMinor }),
        cell: ({ row }) => <span className="tabular-nums">{total(row.original)}</span>,
      },
      { ...column("requester", {
          phone: "hidden",
          exportValue: [
            { label: t("stock.orders.columns.requester"), value: (order) => order.requester.displayName },
            { label: t("stock.orders.columns.requestedAt"), value: (order) => exportDay(order.createdAt) },
          ],
        }), cell: ({ row }) => requested(row.original) },
      {
        ...column("status", { phone: "status", exportValue: (order) => t(orderStatusKey(order)) }),
        cell: ({ row }) => <PurchaseOrderStatusBadge order={row.original} />,
      },
    ];
  }, [t, recordNumber]);
}

/** Stock › Purchase orders: the Purchasing module's tab, every order of the viewer's stores. */
export function OrdersTab() {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me !== undefined && !canReadPurchaseOrders(me.role, me.enabledModules)) {
    return (
      <PermissionDenied
        title={t("stock.page.tabs.orders")}
        icon={<ShoppingCart className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  return <OrdersList />;
}

const FILTER_KEYS = ["status"] as const;
const STATUSES = ["WAITING_APPROVAL", "APPROVED", "REJECTED", "CANCELLED"] as const satisfies readonly PurchaseOrderStatus[];

function OrdersList() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const [filterValues, setFilterValues] = useUrlFilters(FILTER_KEYS);
  const status = filterValues.status as PurchaseOrderStatus | undefined;
  const [ordering, setOrdering] = useState(false);
  const orders = usePurchaseOrders({ status });
  const rows = orders.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = useOrderColumns();
  // role-config: who starts one.
  const mayStart = canOrder(me?.role);
  // The empty list offers the start itself; one branch's empty list offers the other branches instead.
  const { scoped } = useBranchScope();
  const nothingYet = orders.isSuccess && rows.length === 0 && status === undefined;
  const startsBelow = nothingYet && !scoped;
  const filters: DataTableFilter[] = [
    {
      columnId: "status",
      type: "select",
      placeholder: t("stock.orders.columns.status"),
      options: STATUSES.map((value) => ({ value, label: t(`stock.orders.filters.${value}`) })),
    },
  ];
  const open = (orderId: string) => void navigate({ to: "/stock/orders/$orderId", params: { orderId } });

  return (
    <>
      {mayStart && !startsBelow && (
        <PageStart>
          <Button type="button" onClick={() => setOrdering(true)}>
            <Plus className="size-4" aria-hidden />
            {label("submit-purchase-order")}
          </Button>
        </PageStart>
      )}
      <BranchScopeLine className="mb-4" count={orders.isPending ? undefined : rows.length} hasMore={orders.hasNextPage} />
      <div>
        {orders.isError ? (
          <ErrorState
            message={t("stock.orders.loadFailed")}
            retryLabel={t("stock.parts.retry")}
            onRetry={() => void orders.refetch()}
          />
        ) : (
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "number" }}
            onRowClick={(row) => open(row.id)}
            {...(!nothingYet && { filters, filterValues, onFilterChange: setFilterValues })}
            exportAs={{ fileName: t("dataTable.fileNames.purchaseOrders"), loadAll: () => everyPage(orders) }}
            loadMore={{
              hasNextPage: orders.hasNextPage,
              isFetching: orders.isFetchingNextPage,
              onLoadMore: () => void orders.fetchNextPage(),
            }}
            emptyState={
              orders.isPending ? (
                <LoadingState label={t("stock.orders.loading")} />
              ) : (
                <BranchScopedEmptyState
                  icon={<ShoppingCart className="size-7" aria-hidden />}
                  firstRun={{
                    message: t(status === undefined ? "stock.orders.empty" : "stock.orders.emptyFiltered"),
                    ...(status === undefined && mayStart
                      ? { action: { label: label("submit-purchase-order"), onClick: () => setOrdering(true) } }
                      : {}),
                  }}
                />
              )
            }
          />
        )}
      </div>
      {ordering && <PurchaseOrderForm onDone={open} onDismiss={() => setOrdering(false)} />}
    </>
  );
}
