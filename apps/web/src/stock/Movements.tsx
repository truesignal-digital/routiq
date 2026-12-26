import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeftRight } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { StockLedgerItem, StockMovementKind, StockMovementListItem } from "@routiq/contracts";
import { useMeContext, type MeContext } from "@/auth/me.js";
import { DataTable, type DataTableColumn, type DataTableProps } from "@/components/data-table.js";
import { FilterChips } from "@/components/filter-chips";
import { ErrorState, LoadingState } from "@/components/page";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { useCurrentBranch } from "@/shell/branch-context.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { MovementState } from "./MovementState.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canReadCounts, canReadPurchaseOrders, canReadTransfers } from "./permissions.js";
import { ReceiptPanel } from "./Receipts.js";
import { useStockLedger } from "./useStockOverview.js";

/** The kinds the tab offers. The others still filter from an address, and each transfer and return has its own page. */
export const MOVEMENT_FILTER_KINDS = ["RECEIPT", "ISSUE", "ADJUSTMENT"] as const satisfies readonly StockMovementKind[];
export type MovementFilter = StockMovementKind | "ALL";

type Translate = ReturnType<typeof useTranslation>["t"];

const MINUS = "\u2212";

export function formatSignedCount(quantity: number): string {
  return quantity > 0 ? `+${quantity}` : quantity < 0 ? `${MINUS}${-quantity}` : "0";
}

export const OPENS_RECEIPT: ReadonlySet<StockMovementKind> = new Set(["RECEIPT", "RECEIPT_REVERSAL"]);

/** The store's value put right by a receipt, a return or a take-out: no quantity, and no count behind it. */
export function isValueCorrection(row: Pick<StockMovementListItem, "kind" | "quantity" | "count">): boolean {
  return row.kind === "ADJUSTMENT" && row.quantity === 0 && row.count == null;
}

/** What happened, in words. An opening receipt reads "Opening stock"; its reversal stays "Receipt cancelled". */
export function movementTitle(
  row: Pick<StockMovementListItem, "kind" | "opening" | "quantity" | "count">,
  t: Translate,
): string {
  if (isValueCorrection(row)) return t("stock.movements.valueCorrected");
  return row.opening && row.kind === "RECEIPT" ? t("stock.opening.kind") : t(`stock.movements.kinds.${row.kind}`);
}

/**
 * Why the stock changed: the transfer, the vehicle and work order of an issue,
 * the supplier and order of a receipt, what was counted, or a value put right.
 */
export function whyText(row: StockMovementListItem, t: Translate): string | null {
  if (row.transferOrder !== null) return recordNumberText(t, "transfer_order", row.transferOrder.transferNumber);
  if (row.asset !== null) {
    return row.workOrder === null
      ? row.asset.assetCode
      : t("stock.movements.vehicleWorkOrder", {
          vehicle: row.asset.assetCode,
          workOrder: recordNumberText(t, "work_order", row.workOrder.number),
        });
  }
  // Opening stock came from no supplier: the receipt's title says "Opening
  // stock", and its reversal says where the parts it took back came from.
  if (row.opening) return row.kind === "RECEIPT_REVERSAL" ? t("stock.opening.kind") : null;
  if (isValueCorrection(row)) return t("stock.movements.valueCorrectedWhy");
  if (row.count != null) {
    return t("stock.movements.counted", { counted: row.count.countedQuantity, system: row.count.systemQuantity });
  }
  if (row.purchaseOrder !== null) {
    const order = recordNumberText(t, "purchase_order", row.purchaseOrder.orderNumber);
    return row.supplierName === null ? order : t("stock.movements.supplierOrder", { supplier: row.supplierName, order });
  }
  return row.supplierName;
}

interface MovementSource {
  to: string;
  search?: Record<string, string | undefined>;
}

/** The record a movement comes from, when this viewer opens its page. */
export function movementSource(row: StockMovementListItem, me: MeContext | undefined): MovementSource | undefined {
  if (row.transferOrder !== null) {
    return canReadTransfers(me?.role) ? { to: `/stock/transfers/${row.transferOrder.id}` } : undefined;
  }
  if (row.asset !== null) {
    if (me?.enabledModules.includes("ASSETS") !== true) return undefined;
    return row.workOrder !== null && me.enabledModules.includes("MAINTENANCE")
      ? { to: `/assets/${row.asset.id}/maintenance`, search: { panel: `work_order:${row.workOrder.id}` } }
      : { to: `/assets/${row.asset.id}` };
  }
  if (isValueCorrection(row)) return undefined;
  if (row.kind === "ADJUSTMENT") {
    return canReadCounts(me?.role) ? { to: "/stock/counts", search: { status: "APPROVED" } } : undefined;
  }
  if (row.purchaseOrder !== null && canReadPurchaseOrders(me?.role, me?.enabledModules)) {
    return { to: `/stock/orders/${row.purchaseOrder.id}` };
  }
  return undefined;
}

function Why({ row }: { row: StockLedgerItem }) {
  const { t } = useTranslation();
  const source = movementSource(row, useMeContext());
  const text = whyText(row, t);
  if (isValueCorrection(row)) return <span className="block max-w-72 min-w-40 whitespace-normal">{text}</span>;
  if (text === null || source === undefined) return text;
  return (
    <Link
      to={source.to}
      {...(source.search === undefined ? {} : { search: source.search })}
      className="underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground"
    >
      {text}
    </Link>
  );
}

function useMovementColumns(valueShown: boolean): DataTableColumn<StockLedgerItem>[] {
  const { t } = useTranslation();
  const { currentBranch, options } = useCurrentBranch();
  return useMemo<DataTableColumn<StockLedgerItem>[]>(() => {
    // Signed: what came in is +, what went out is −.
    const quantityText = (row: StockLedgerItem) => formatSignedCount(row.quantity);
    const columns: DataTableColumn<StockLedgerItem>[] = [
      {
        id: "date",
        header: t("stock.movements.columns.date"),
        meta: {
          phone: "meta",
          phoneOrder: 1,
          label: t("stock.movements.columns.date"),
          phoneText: (row) => formatDate(row.economicDate, undefined, "short"),
        },
        cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.economicDate, undefined, "short")}</span>,
      },
      {
        id: "part",
        header: t("stock.movements.columns.part"),
        meta: { phone: "title", label: t("stock.movements.columns.part") },
        cell: ({ row }) => <span className="font-medium">{row.original.item.name}</span>,
      },
      {
        id: "quantity",
        header: t("stock.movements.columns.quantity"),
        meta: valueShown
          ? { phone: "meta", phoneOrder: 2, label: t("stock.movements.columns.quantity"), phoneText: quantityText }
          : { phone: "value", label: t("stock.movements.columns.quantity"), phoneText: quantityText },
        cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{quantityText(row.original)}</span>,
      },
    ];
    // role-config: the value is for Direction, the Administrateur and Finance (Proposed 2).
    if (valueShown) {
      columns.push({
        id: "value",
        header: t("stock.movements.columns.value"),
        meta: {
          phone: "value",
          label: t("stock.movements.columns.value"),
          phoneText: (row) => (row.valueMinor === null ? null : formatMoney(row.valueMinor, { sign: { context: "net" } })),
        },
        cell: ({ row }) =>
          row.original.valueMinor === null ? null : (
            <span className="whitespace-nowrap tabular-nums">{formatMoney(row.original.valueMinor, { sign: { context: "net" } })}</span>
          ),
      });
    }
    if (currentBranch === undefined && options.length > 1) {
      const branchOf = ({ location }: StockLedgerItem) =>
        options.find((branch) => branch.id === location.branchId)?.name ?? location.name;
      columns.push({
        id: "branch",
        header: t("stock.movements.columns.branch"),
        meta: { phone: "meta", phoneOrder: 4, label: t("stock.movements.columns.branch"), phoneText: branchOf },
        cell: ({ row }) => branchOf(row.original),
      });
    }
    columns.push(
      {
        id: "why",
        header: t("stock.movements.columns.why"),
        meta: {
          phone: "meta",
          phoneOrder: 3,
          label: t("stock.movements.columns.why"),
          // The phone's one line cuts a sentence, and what it cuts is that the quantity stays.
          phoneText: (row) => (isValueCorrection(row) ? t("stock.movements.quantityUnchanged") : whyText(row, t)),
        },
        cell: ({ row }) => <Why row={row.original} />,
      },
      {
        id: "kind",
        header: t("stock.movements.columns.kind"),
        meta: { phone: "status", label: t("stock.movements.columns.kind") },
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-2">
            {movementTitle(row.original, t)}
            <MovementState row={row.original} />
          </span>
        ),
      },
    );
    return columns;
  }, [t, valueShown, currentBranch, options]);
}

/**
 * Movements as a list, on the Movements tab and the Overview. A receipt or its
 * reversal opens in the receipt panel, everything else on the page of the
 * record it comes from.
 */
export function MovementsTable({
  rows,
  valueShown,
  emptyState,
  loadMore,
}: {
  rows: StockLedgerItem[];
  valueShown: boolean;
  emptyState: ReactNode;
  loadMore?: NonNullable<DataTableProps<StockLedgerItem>["loadMore"]>;
}) {
  const [open, setOpen] = useState<string | undefined>(undefined);
  const navigate = useNavigate();
  const me = useMeContext();
  const columns = useMovementColumns(valueShown);
  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        primaryColumn={{ columnId: "part" }}
        onRowClick={(row) => {
          if (OPENS_RECEIPT.has(row.kind)) return setOpen(row.id);
          const source = movementSource(row, me);
          if (source !== undefined) void navigate(source);
        }}
        {...(loadMore === undefined ? {} : { loadMore })}
        emptyState={emptyState}
      />
      {open !== undefined && <ReceiptPanel key={open} movementId={open} onOpen={setOpen} onClose={() => setOpen(undefined)} />}
    </>
  );
}

/**
 * Stock › Movements (docs/specs/stock.md, slice 5): every movement of the
 * stores in the caller's branches, newest first, filtered by kind (in the
 * address), by part and by the shell's branch.
 */
export function MovementsTab({ kind, onKindChange }: { kind: MovementFilter; onKindChange: (kind: MovementFilter) => void }) {
  const { t } = useTranslation();
  const [part, setPart] = useState<PartChoice | null>(null);
  const ledger = useStockLedger({
    ...(kind === "ALL" ? {} : { kind }),
    ...(part === null ? {} : { itemId: part.id }),
  });
  const rows = ledger.data?.pages.flatMap((page) => page.items) ?? [];
  const icon = <ArrowLeftRight className="size-7" aria-hidden />;

  return (
    <div data-slot="stock-movements" className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="sm:w-80">
          <PartPicker label={t("stock.movements.filters.part")} value={part} onChange={setPart} canCreate={false} />
        </div>
        <FilterChips
          layout="wrap"
          label={t("stock.movements.filters.kind")}
          value={kind}
          onChange={onKindChange}
          options={[
            { key: "ALL", label: t("stock.movements.filters.all") },
            ...(kind === "ALL" || MOVEMENT_FILTER_KINDS.some((offered) => offered === kind)
              ? MOVEMENT_FILTER_KINDS
              : [...MOVEMENT_FILTER_KINDS, kind]
            ).map((key) => ({ key, label: t(`stock.movements.filters.${key}`) })),
          ]}
        />
      </div>
      <BranchScopeLine count={ledger.isPending ? undefined : rows.length} hasMore={ledger.hasNextPage} />
      {ledger.isError ? (
        <ErrorState
          message={t("stock.movements.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void ledger.refetch()}
        />
      ) : (
        <MovementsTable
          rows={rows}
          valueShown={ledger.data?.pages[0]?.valueShown ?? false}
          loadMore={{
            hasNextPage: ledger.hasNextPage,
            isFetching: ledger.isFetchingNextPage,
            onLoadMore: () => void ledger.fetchNextPage(),
          }}
          emptyState={
            ledger.isPending ? (
              <LoadingState label={t("stock.movements.loading")} />
            ) : (
              <BranchScopedEmptyState icon={icon} firstRun={{ message: t("stock.movements.empty") }} />
            )
          }
        />
      )}
    </div>
  );
}
