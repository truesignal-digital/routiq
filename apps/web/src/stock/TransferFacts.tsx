import { useTranslation } from "react-i18next";
import type { TransferOrderListItem } from "@routiq/contracts";
import { useRecordNumber } from "@/lib/record-number.js";
import { unitsNotSent } from "./TransferStatusBadge.js";

/** The transfer a form acts on, so nobody acts on a number alone. */
export function TransferFacts({ transfer }: { transfer: TransferOrderListItem }) {
  const { t } = useTranslation();
  const recordNumber = useRecordNumber();
  const items = { count: transfer.lineCount, units: transfer.requestedUnits };
  return (
    <dl data-slot="transfer-facts" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">{t("stock.transfers.columns.route")}</dt>
      <dd>{t("stock.transfers.route", { from: transfer.source.branch.name, to: transfer.destination.branch.name })}</dd>
      <dt className="text-muted-foreground">{t("stock.transfers.columns.items")}</dt>
      <dd>
        {unitsNotSent(transfer) === 0
          ? t("stock.transfers.itemsLine", items)
          : t("stock.transfers.itemsLineShort", { ...items, sent: transfer.dispatchedUnits })}
      </dd>
      <dt className="text-muted-foreground">{t("stock.transfers.columns.number")}</dt>
      <dd className="tabular-nums">{recordNumber("transfer_order", transfer.transferNumber)}</dd>
    </dl>
  );
}
