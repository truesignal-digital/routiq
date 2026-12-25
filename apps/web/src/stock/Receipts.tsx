import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { PackageOpen, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { StockMovementDetail, StockMovementListItem } from "@routiq/contracts";
import { FormPanel, FormPanelHeader } from "@/components/command-form.js";
import { DataTable, type DataTableColumn } from "@/components/data-table.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { NotRecorded } from "@/components/not-recorded.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import { Fact, FactsSection } from "@/components/record-page.js";
import { RecordNumber } from "@/components/record-number.js";
import { StatusBadge } from "@/components/status-badge.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCommandLabel } from "@/commands/labels.js";
import { formatDate, formatDateInput, formatMoney } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useMeContext } from "../auth/me.js";
import { canReadFinanceEntries } from "../finance/permissions.js";
import { EntryStatusBadge } from "../finance/EntryStatusBadge.js";
import { canReadPurchaseOrders, canReverseReceipts, canSeeStockValue } from "./permissions.js";
import { ReverseReceiptForm } from "./ReverseReceiptForm.js";
import { usePartMovements, useStockMovement } from "./useStockMovements.js";

/** A receipt row's state: taken back, the row that took it back, or standing. */
function ReceiptStatus({ row }: { row: Pick<StockMovementListItem, "kind" | "reversedByMovementId" | "flags"> }) {
  const { t } = useTranslation();
  if (row.kind === "RECEIPT_REVERSAL") {
    return (
      <span className="flex flex-wrap gap-1">
        <StatusBadge tone="neutral" icon={null}>
          {t("stock.receipts.status.reversal")}
        </StatusBadge>
        {row.flags.includes("NEGATIVE_BALANCE") && (
          <StatusBadge tone="warning">{t("stock.receipts.status.negative")}</StatusBadge>
        )}
      </span>
    );
  }
  if (row.reversedByMovementId !== null) {
    return <StatusBadge tone="danger">{t("stock.receipts.status.reversed")}</StatusBadge>;
  }
  // No icon: the plain state, and on a 390 px phone row the badge's width is
  // taken from the meta line ("Réceptionné" is the widest status).
  return (
    <StatusBadge tone="success" icon={null}>
      {t("stock.receipts.status.received")}
    </StatusBadge>
  );
}

function useReceiptColumns(showValue: boolean): DataTableColumn<StockMovementListItem>[] {
  const { t } = useTranslation();
  return useMemo<DataTableColumn<StockMovementListItem>[]>(() => {
    // role-config: the Technicien receives by count; price and total are not
    // theirs (Proposed 2, #834), and the read sends them null.
    const valueColumns: DataTableColumn<StockMovementListItem>[] = showValue
      ? [
          {
            id: "unitPrice",
            header: t("stock.receipts.columns.unitPrice"),
            meta: { phone: "hidden", label: t("stock.receipts.columns.unitPrice") },
            cell: ({ row }) =>
              row.original.unitPriceMinor === null ? (
                <NotRecorded />
              ) : (
                <span className="tabular-nums">{formatMoney(row.original.unitPriceMinor)}</span>
              ),
          },
          {
            id: "total",
            header: t("stock.receipts.columns.total"),
            meta: {
              phone: "value",
              label: t("stock.receipts.columns.total"),
              phoneText: (item) => (item.valueMinor === null ? null : formatMoney(item.valueMinor)),
            },
            cell: ({ row }) =>
              row.original.valueMinor === null ? null : (
                <span className="tabular-nums">{formatMoney(row.original.valueMinor)}</span>
              ),
          },
        ]
      : [];
    return [
      {
        id: "date",
        header: t("stock.receipts.columns.date"),
        meta: { phone: "title", label: t("stock.receipts.columns.date") },
        cell: ({ row }) => <span className="font-medium">{formatDate(row.original.economicDate, undefined, "short")}</span>,
      },
      {
        id: "supplier",
        header: t("stock.receipts.columns.supplier"),
        // Last on the phone line: the only long text, so the ellipsis cuts it
        // and not the price or the warranty (#828 review).
        meta: {
          phone: "meta",
          phoneOrder: 3,
          label: t("stock.receipts.columns.supplier"),
          // Opening stock came from no supplier: it was on the shelf at go-live.
          phoneText: (item) => (item.opening ? t("stock.opening.kind") : item.supplierName),
        },
        cell: ({ row }) =>
          row.original.opening ? (
            <span data-slot="opening-stock">{t("stock.opening.kind")}</span>
          ) : (
            (row.original.supplierName ?? <NotRecorded />)
          ),
      },
      {
        id: "quantity",
        header: t("stock.receipts.columns.quantity"),
        meta: {
          phone: "meta",
          phoneOrder: 1,
          label: t("stock.receipts.columns.quantity"),
          // "10 × 5 000 FCFA": the unit price rides with the quantity on a phone.
          phoneText: (item) =>
            item.unitPriceMinor === null
              ? t("stock.receipts.quantityLine", { quantity: item.quantity })
              : t("stock.receipts.quantityPriceLine", {
                  quantity: item.quantity,
                  price: formatMoney(item.unitPriceMinor, { currency: item.currency }),
                }),
        },
        cell: ({ row }) => <span className="tabular-nums">{row.original.quantity}</span>,
      },
      ...valueColumns,
      {
        id: "warrantyEnd",
        header: t("stock.receipts.columns.warrantyEnd"),
        meta: {
          phone: "meta",
          phoneOrder: 2,
          label: t("stock.receipts.columns.warrantyEnd"),
          // "Gar. 30/06/2027": the numeric day stays whole beside the widest
          // status badge at 390 px; the receipt panel gives the date in words.
          phoneText: (item) =>
            item.warrantyEndDate === null
              ? null
              : t("stock.receipts.warrantyLine", { date: formatDateInput(item.warrantyEndDate) }),
        },
        cell: ({ row }) =>
          row.original.warrantyEndDate === null ? (
            <NotRecorded />
          ) : (
            formatDate(row.original.warrantyEndDate, undefined, "short")
          ),
      },
      {
        id: "status",
        header: t("stock.receipts.columns.status"),
        meta: { phone: "status", label: t("stock.receipts.columns.status") },
        cell: ({ row }) => <ReceiptStatus row={row.original} />,
      },
    ];
  }, [t, showValue]);
}

/**
 * A part's Receipts history (#757): every receipt of the part, newest first,
 * with its date, supplier, quantity, unit price, total and warranty end. A
 * reversed receipt keeps its row, marked, beside the row that reversed it.
 * Each row opens the receipt.
 */
export function PartReceipts({ itemId, partName }: { itemId: string; partName: string }) {
  const { t } = useTranslation();
  const movements = usePartMovements(itemId, "RECEIPTS");
  const rows = movements.data?.pages.flatMap((page) => page.items) ?? [];
  const me = useMeContext();
  const columns = useReceiptColumns(canSeeStockValue(me?.role));
  const [open, setOpen] = useState<string | undefined>(undefined);

  return (
    <section data-slot="part-receipts" aria-labelledby="part-receipts-title" className="flex flex-col gap-3">
      <h2 id="part-receipts-title" className="text-base font-semibold">
        {t("stock.receipts.title")}
      </h2>
      {movements.isError ? (
        <ErrorState
          message={t("stock.receipts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void movements.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "date" }}
          onRowClick={(row) => setOpen(row.id)}
          loadMore={{
            hasNextPage: movements.hasNextPage,
            isFetching: movements.isFetchingNextPage,
            onLoadMore: () => void movements.fetchNextPage(),
          }}
          emptyState={
            movements.isPending ? (
              <LoadingState label={t("stock.receipts.loading")} />
            ) : (
              <EmptyState
                icon={<PackageOpen className="size-7" aria-hidden />}
                message={t("stock.receipts.empty", { part: partName })}
              />
            )
          }
        />
      )}
      {open !== undefined && (
        <ReceiptPanel key={open} movementId={open} onOpen={setOpen} onClose={() => setOpen(undefined)} />
      )}
    </section>
  );
}

/**
 * One receipt in the side panel: the part, quantity, price and total, the
 * supplier, the warranty, the invoice in Money and its photo. Direction and
 * the Administrateur reverse it from here, in the same panel.
 */
export function ReceiptPanel({
  movementId,
  onOpen,
  onClose,
}: {
  movementId: string;
  /** Moves the panel to another movement: the reversal, or the receipt it reversed. */
  onOpen: (movementId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const movement = useStockMovement(movementId);
  const [reversing, setReversing] = useState(false);
  const detail = movement.data;
  const title =
    detail?.kind === "RECEIPT_REVERSAL"
      ? t("stock.receipt.reversalTitle")
      : detail?.opening === true
        ? t("stock.opening.title")
        : t("stock.receipt.title");

  return (
    <FormPanel onClose={onClose}>
      {reversing && detail !== undefined && detail.valueMinor !== null ? (
        <ReverseReceiptForm
          surface="panel"
          back={{ label: title, onBack: () => setReversing(false) }}
          receipt={{
            id: detail.id,
            partName: detail.item.name,
            quantity: detail.quantity,
            valueMinor: detail.valueMinor,
            opening: detail.opening,
          }}
          onDone={() => setReversing(false)}
          onDismiss={() => setReversing(false)}
        />
      ) : (
        <>
          <FormPanelHeader
            title={title}
            description={detail === undefined ? undefined : <RecordNumber>{`#${detail.movementNumber}`}</RecordNumber>}
          />
          <div className="flex flex-col gap-4 p-4">
            {movement.isError ? (
              <ErrorState
                message={t("stock.receipt.loadFailed")}
                retryLabel={t("stock.parts.retry")}
                onRetry={() => void movement.refetch()}
              />
            ) : detail === undefined ? (
              <LoadingState label={t("stock.receipt.loading")} />
            ) : (
              <ReceiptFacts
                detail={detail}
                canReadEntry={canReadFinanceEntries(me?.role, me?.enabledModules)}
                onOpen={onOpen}
              />
            )}
            {detail?.kind === "RECEIPT" &&
              detail.purchaseOrder === null &&
              detail.reversedByMovementId === null &&
              canReverseReceipts(me?.role) && (
              <div>
                <Button type="button" variant="outline" onClick={() => setReversing(true)}>
                  <Undo2 className="size-4" aria-hidden />
                  {label("reverse-stock-receipt")}
                </Button>
              </div>
            )}
          </div>
        </>
      )}
    </FormPanel>
  );
}

function ReceiptFacts({
  detail,
  canReadEntry,
  onOpen,
}: {
  detail: StockMovementDetail;
  canReadEntry: boolean;
  onOpen: (movementId: string) => void;
}) {
  const { t } = useTranslation();
  const recordNumber = useRecordNumber();
  const me = useMeContext();
  const canReadOrder = canReadPurchaseOrders(me?.role, me?.enabledModules);
  const entry = detail.entry;
  const linked = detail.reversedByMovementId ?? detail.reversesMovementId;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <ReceiptStatus row={detail} />
        {linked !== null && (
          <Button type="button" variant="link" className="px-0" onClick={() => onOpen(linked)}>
            {detail.kind === "RECEIPT" ? t("stock.receipt.openReversal") : t("stock.receipt.openReceipt")}
          </Button>
        )}
      </div>
      <FactsSection title={detail.opening ? t("stock.opening.groups.what") : t("stock.receive.groups.what")}>
        <Fact label={t("stock.receive.part")} value={detail.item.name} />
        <Fact
          label={detail.opening ? t("stock.opening.date") : t("stock.receive.date")}
          value={formatDate(detail.economicDate)}
        />
        <Fact
          label={t("stock.receive.quantity")}
          value={
            <span className="tabular-nums">
              {t("stock.receipt.quantityWithUnit", { quantity: detail.quantity, unit: t(`stock.units.${detail.item.unit}`) })}
            </span>
          }
        />
        {detail.unitPriceMinor !== null && (
          <Fact label={t("stock.receive.unitPrice")} value={<span className="tabular-nums">{formatMoney(detail.unitPriceMinor)}</span>} />
        )}
        {/* role-config: price and total only for the roles the read sends them to (#834). */}
        {detail.valueMinor !== null && (
          <Fact label={t("stock.receive.total")} value={<span className="tabular-nums">{formatMoney(detail.valueMinor)}</span>} />
        )}
        <Fact label={t("stock.receipt.store")} value={detail.location.name} />
        {detail.kind === "RECEIPT_REVERSAL" && (
          <Fact label={t("stock.reverse.reason")} value={detail.reasonCode === null ? null : t(`reasonCodes.${detail.reasonCode}`)} />
        )}
        {detail.reasonText !== null && (
          <Fact
            label={detail.kind === "RECEIPT" && detail.opening ? t("stock.opening.note") : t("stock.reverse.otherReason")}
            value={detail.reasonText}
            wide
          />
        )}
      </FactsSection>
      {detail.opening ? (
        // Opening stock has no supplier and no invoice: it was paid for before ROUTIQ.
        <p data-slot="opening-no-money" className="text-sm text-muted-foreground">
          {t("stock.opening.noMoney")}
        </p>
      ) : (
        <FactsSection
          title={detail.purchaseOrder === null ? t("stock.receive.groups.invoice") : t("stock.receipt.order")}
        >
          <Fact label={t("stock.receive.supplier")} value={detail.supplierName} />
          {detail.purchaseOrder !== null && (
            <Fact
              label={t("stock.receipt.order")}
              value={
                canReadOrder ? (
                  <Link
                    to="/stock/orders/$orderId"
                    params={{ orderId: detail.purchaseOrder.id }}
                    className={buttonVariants({ variant: "link", className: "h-auto px-0" })}
                  >
                    <RecordNumber>{recordNumber("purchase_order", detail.purchaseOrder.orderNumber)}</RecordNumber>
                  </Link>
                ) : (
                  // Purchasing is off, or not this role's: the receipt still says which order it came from.
                  <RecordNumber>{recordNumber("purchase_order", detail.purchaseOrder.orderNumber)}</RecordNumber>
                )
              }
            />
          )}
          {entry !== null && detail.purchaseOrder === null && (
            <>
              <Fact
                label={t("stock.receive.paymentMethod")}
                value={t(`finance.record.paymentMethods.${entry.paymentMethod.toLowerCase()}`)}
              />
              <Fact
                label={t("stock.receipt.entry")}
                value={
                  <span className="flex flex-wrap items-center gap-2">
                    {canReadEntry ? (
                      <Link
                        to="/finance/entries/$entryId"
                        params={{ entryId: entry.id }}
                        className={buttonVariants({ variant: "link", className: "h-auto px-0" })}
                      >
                        <RecordNumber>{entry.entryNumber}</RecordNumber>
                      </Link>
                    ) : (
                      <RecordNumber>{entry.entryNumber}</RecordNumber>
                    )}
                    <EntryStatusBadge status={entry.status} />
                  </span>
                }
                wide
              />
            </>
          )}
        </FactsSection>
      )}
      {detail.kind === "RECEIPT" && !detail.opening && (
        <FactsSection title={t("stock.receipt.warranty")}>
          <Fact label={t("stock.receive.warrantyStart")} value={detail.warrantyStartDate === null ? null : formatDate(detail.warrantyStartDate)} />
          <Fact label={t("stock.receive.warrantyEnd")} value={detail.warrantyEndDate === null ? null : formatDate(detail.warrantyEndDate)} />
          <Fact
            label={t("stock.receive.warrantyKm")}
            value={
              detail.warrantyKmLimit === null ? null : t("stock.receipt.kmLimit", { km: detail.warrantyKmLimit })
            }
          />
        </FactsSection>
      )}
      {detail.kind === "RECEIPT" && !detail.opening && detail.purchaseOrder === null && (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("stock.receive.invoice")}</h3>
          {detail.evidence.length === 0 ? (
            <NotRecorded />
          ) : (
            <ul className="divide-y rounded-lg border">
              {detail.evidence.map((file) => (
                <RecordFileRow
                  key={file.artifactId}
                  name={file.originalFileName ?? t("stock.receive.invoice")}
                  mimeType={file.mimeType}
                  downloadPath={`/v1/stock/movements/${detail.id}/artifacts/${file.artifactId}/download-url`}
                />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
