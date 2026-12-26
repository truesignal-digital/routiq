import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import { useRecordNumber } from "@/lib/record-number.js";
import type { PrintListProps } from "@/modules/manifest.js";
import { transferOrderQueryOptions, useTransferOrders } from "./useTransferOrders.js";
import { transferOrderPapers } from "./papers.js";

/** The transfer orders of the Forms page. */
export function PrintTransfers({ search }: PrintListProps) {
  const { t } = useTranslation();
  const slug = useActiveSession()?.workspaceSlug;
  const recordNumber = useRecordNumber();
  const fresh = useFreshRecord();
  return (
    <PrintableRecords
      form="transfer"
      query={useTransferOrders({ search })}
      rowsOf={(page) => page.items}
      describe={(transfer) => ({
        id: transfer.id,
        name: recordNumber("transfer_order", transfer.transferNumber),
        about: `${t("activities.detail.routeValue", {
          from: transfer.source.branch.name,
          to: transfer.destination.branch.name,
        })} · ${t(`stock.transfers.status.${transfer.status}`)}`,
        date: transfer.createdAt,
        to: `/stock/transfers/${transfer.id}`,
        print: async (context) => {
          const [{ transferOrderPaper }, detail] = await Promise.all([
            transferOrderPapers(),
            fresh(transferOrderQueryOptions(slug, transfer.id)),
          ]);
          return transferOrderPaper(detail, context);
        },
      })}
    />
  );
}
