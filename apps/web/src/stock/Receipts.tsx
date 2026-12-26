import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { StockMovementDetail } from "@routiq/contracts";
import { FormDialogHeader, RecordSheet } from "@/components/command-form.js";
import { ErrorState, LoadingState } from "@/components/page";
import { NotRecorded } from "@/components/not-recorded.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import { Fact, FactsSection } from "@/components/record-page.js";
import { RecordNumber } from "@/components/record-number.js";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCommandLabel } from "@/commands/labels.js";
import { PrintButton } from "@/print/PrintButton.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useMeContext } from "../auth/me.js";
import { canReadFinanceEntries } from "../finance/permissions.js";
import { EntryStatusBadge } from "../finance/EntryStatusBadge.js";
import { canReadPurchaseOrders, canReverseReceipts } from "./permissions.js";
import { MovementState } from "./MovementState.js";
import { ReverseReceiptForm } from "./ReverseReceiptForm.js";
import { useStockMovement } from "./useStockMovements.js";
import { unitWord } from "./unit-word.js";
import { receiptPapers } from "./papers.js";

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
    <RecordSheet onClose={onClose}>
      <FormDialogHeader title={title} />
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
        {detail !== undefined && (
          <div className="flex flex-wrap gap-2">
            <PrintButton build={async (context) => (await receiptPapers()).receiptPaper(detail, context)} />
            {detail.kind === "RECEIPT" &&
              detail.purchaseOrder === null &&
              detail.reversedByMovementId === null &&
              canReverseReceipts(me?.role) && (
                <Button type="button" variant="outline" onClick={() => setReversing(true)}>
                  <Undo2 className="size-4" aria-hidden />
                  {label("reverse-stock-receipt")}
                </Button>
              )}
          </div>
        )}
      </div>
      {reversing && detail !== undefined && detail.valueMinor !== null && (
        <ReverseReceiptForm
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
      )}
    </RecordSheet>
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
  const hasWarranty =
    detail.warrantyStartDate !== null || detail.warrantyEndDate !== null || detail.warrantyKmLimit !== null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <MovementState row={detail} />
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
              {detail.item.unit === "PIECE"
                ? detail.quantity
                : t("stock.receipt.quantityWithUnit", {
                    quantity: detail.quantity,
                    unit: unitWord(t, detail.item.unit, detail.quantity),
                  })}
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
        <Fact label={t("stock.receipt.number")} value={<RecordNumber>{`#${detail.movementNumber}`}</RecordNumber>} />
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
          {!hasWarranty && <Fact label={t("stock.receive.warrantyEnd")} value={null} />}
          {hasWarranty && (
            <>
              <Fact
                label={t("stock.receive.warrantyStart")}
                value={detail.warrantyStartDate === null ? null : formatDate(detail.warrantyStartDate)}
              />
              <Fact
                label={t("stock.receive.warrantyEnd")}
                value={detail.warrantyEndDate === null ? null : formatDate(detail.warrantyEndDate)}
              />
              <Fact
                label={t("stock.receive.warrantyKm")}
                value={
                  detail.warrantyKmLimit === null ? null : t("stock.receipt.kmLimit", { km: detail.warrantyKmLimit })
                }
              />
            </>
          )}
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
