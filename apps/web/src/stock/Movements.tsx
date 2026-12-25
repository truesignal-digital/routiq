import { useMemo, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { StockLedgerItem, StockMovementKind } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { DataTable, type DataTableColumn } from "@/components/data-table.js";
import { FilterChips } from "@/components/filter-chips";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { StatusBadge } from "@/components/status-badge.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import type { PartChoice } from "./PartForms.js";
import { PartPicker } from "./PartPicker.js";
import { canReadTransfers } from "./permissions.js";
import { ReceiptPanel } from "./Receipts.js";
import { useStockLedger } from "./useStockOverview.js";

/** The kinds the tab filters on. Adjustments join with counts (slice 6). */
export const MOVEMENT_FILTER_KINDS = ["RECEIPT", "RECEIPT_REVERSAL", "ISSUE", "RETURN", "TRANSFER_OUT", "TRANSFER_IN"] as const satisfies readonly StockMovementKind[];
export type MovementFilter = StockMovementKind | "ALL";

const MINUS = "\u2212";

function formatSignedCount(quantity: number): string {
  return quantity > 0 ? `+${quantity}` : quantity < 0 ? `${MINUS}${-quantity}` : "0";
}

const OPENS_RECEIPT: ReadonlySet<StockMovementKind> = new Set(["RECEIPT", "RECEIPT_REVERSAL"]);

const INCOMING: ReadonlySet<StockMovementKind> = new Set(["RECEIPT", "RETURN", "TRANSFER_IN"]);

function KindBadge({ row }: { row: Pick<StockLedgerItem, "kind" | "flags" | "opening"> }) {
  const { t } = useTranslation();
  // An opening receipt reads "Opening stock"; its reversal stays "Receipt cancelled".
  const kindLabel = row.opening && row.kind === "RECEIPT" ? t("stock.opening.kind") : t(`stock.movements.kinds.${row.kind}`);
  return (
    <span className="flex flex-wrap gap-1">
      <StatusBadge tone={INCOMING.has(row.kind) ? "success" : "neutral"} icon={null}>
        {kindLabel}
      </StatusBadge>
      {row.flags.includes("NEGATIVE_BALANCE") && (
        <StatusBadge tone="warning">{t("stock.receipts.status.negative")}</StatusBadge>
      )}
    </span>
  );
}

/** Where the parts went or came from: a transfer, the vehicle and work order of an issue, the supplier of a receipt. */
function whereText(row: StockLedgerItem, t: ReturnType<typeof useTranslation>["t"]): string | null {
  if (row.transferOrder !== null) return recordNumberText(t, "transfer_order", row.transferOrder.transferNumber);
  if (row.asset !== null) {
    return row.workOrder === null
      ? row.asset.assetCode
      : t("stock.movements.vehicleWorkOrder", {
          vehicle: row.asset.assetCode,
          workOrder: recordNumberText(t, "work_order", row.workOrder.number),
        });
  }
  // Opening stock came from no supplier: the receipt's badge says "Opening
  // stock", and its reversal says where the parts it took back came from.
  if (row.opening) return row.kind === "RECEIPT_REVERSAL" ? t("stock.opening.kind") : null;
  return row.supplierName;
}

function useMovementColumns(valueShown: boolean): DataTableColumn<StockLedgerItem>[] {
  const { t } = useTranslation();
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
    columns.push(
      {
        id: "where",
        header: t("stock.movements.columns.where"),
        meta: { phone: "meta", phoneOrder: 3, label: t("stock.movements.columns.where"), phoneText: (row) => whereText(row, t) },
        cell: ({ row }) => whereText(row.original, t),
      },
      {
        id: "kind",
        header: t("stock.movements.columns.kind"),
        meta: { phone: "status", label: t("stock.movements.columns.kind") },
        cell: ({ row }) => <KindBadge row={row.original} />,
      },
    );
    return columns;
  }, [t, valueShown]);
}

/**
 * Stock › Movements (docs/specs/stock.md, slice 5): every movement of the
 * stores in the caller's branches, newest first, filtered by kind (in the
 * address) and by part. A receipt or its reversal opens in the receipt panel, a
 * transfer on its own page.
 */
export function MovementsTab({ kind, onKindChange }: { kind: MovementFilter; onKindChange: (kind: MovementFilter) => void }) {
  const { t } = useTranslation();
  const [part, setPart] = useState<PartChoice | null>(null);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const navigate = useNavigate();
  const opensTransfers = canReadTransfers(useMeContext()?.role);
  const ledger = useStockLedger({
    ...(kind === "ALL" ? {} : { kind }),
    ...(part === null ? {} : { itemId: part.id }),
  });
  const rows = ledger.data?.pages.flatMap((page) => page.items) ?? [];
  const valueShown = ledger.data?.pages[0]?.valueShown ?? false;
  const columns = useMovementColumns(valueShown);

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
            ...MOVEMENT_FILTER_KINDS.map((key) => ({ key, label: t(`stock.movements.filters.${key}`) })),
          ]}
        />
      </div>
      {ledger.isError ? (
        <ErrorState
          message={t("stock.movements.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void ledger.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "part" }}
          onRowClick={(row) => {
            if (OPENS_RECEIPT.has(row.kind)) setOpen(row.id);
            else if (row.transferOrder !== null && opensTransfers) {
              void navigate({ to: "/stock/transfers/$transferId", params: { transferId: row.transferOrder.id } });
            }
          }}
          loadMore={{
            hasNextPage: ledger.hasNextPage,
            isFetching: ledger.isFetchingNextPage,
            onLoadMore: () => void ledger.fetchNextPage(),
          }}
          emptyState={
            ledger.isPending ? (
              <LoadingState label={t("stock.movements.loading")} />
            ) : (
              <EmptyState icon={<ArrowLeftRight className="size-7" aria-hidden />} message={t("stock.movements.empty")} />
            )
          }
        />
      )}
      {open !== undefined && <ReceiptPanel key={open} movementId={open} onOpen={setOpen} onClose={() => setOpen(undefined)} />}
    </div>
  );
}
