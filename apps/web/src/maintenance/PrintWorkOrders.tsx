import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import { useRecordNumber } from "@/lib/record-number.js";
import type { PrintListProps } from "@/modules/manifest.js";
import { workOrderMoneyShown } from "./permissions.js";
import { useWorkOrders, workOrderQueryOptions } from "./useMaintenance.js";
import { workOrderPapers } from "./papers.js";

/** The work orders of the Forms page. */
export function PrintWorkOrders({ search }: PrintListProps) {
  const { t } = useTranslation();
  const me = useMeContext();
  const slug = useActiveSession()?.workspaceSlug;
  const recordNumber = useRecordNumber();
  const fresh = useFreshRecord();
  const orders = useWorkOrders(search === undefined ? {} : { search });
  return (
    <PrintableRecords
      form="work-order"
      query={orders}
      rowsOf={(page) => page.items}
      describe={(order) => ({
        id: order.id,
        name: recordNumber("work_order", order.number),
        about: [
          order.status === "CANCELLED" && t("maintenance.workOrders.status.CANCELLED"),
          order.status === "REJECTED" && t("maintenance.workOrders.status.REJECTED"),
          order.asset.assetCode,
          order.description,
        ]
          .filter(Boolean)
          .join(" · "),
        date: order.createdAt,
        to: `/assets/${order.asset.id}/maintenance?panel=work_order:${order.id}`,
        print: async (context) => {
          const [{ workOrderPaper }, detail] = await Promise.all([
            workOrderPapers(),
            fresh(workOrderQueryOptions(slug, order.id)),
          ]);
          return workOrderPaper(detail, workOrderMoneyShown(me?.role, me?.enabledModules), context);
        },
      })}
    />
  );
}
