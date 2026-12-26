import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import { useRecordNumber } from "@/lib/record-number.js";
import type { PrintListProps } from "@/modules/manifest.js";
import { orderStatusKey } from "./PurchaseOrderStatusBadge.js";
import { purchaseOrderQueryOptions, usePurchaseDeliveries, usePurchaseOrders } from "./usePurchaseOrders.js";
import { purchaseOrderPapers } from "./papers.js";

/** The purchase orders of the Forms page. */
export function PrintPurchaseOrders({ search }: PrintListProps) {
  const { t } = useTranslation();
  const slug = useActiveSession()?.workspaceSlug;
  const recordNumber = useRecordNumber();
  const fresh = useFreshRecord();
  return (
    <PrintableRecords
      form="purchase-order"
      amounts
      query={usePurchaseOrders({ search })}
      rowsOf={(page) => page.items}
      describe={(order) => ({
        id: order.id,
        name: recordNumber("purchase_order", order.orderNumber),
        about: `${order.supplier.name} · ${t(orderStatusKey(order))}`,
        date: order.createdAt,
        amount: { minor: order.totalMinor, currency: order.currency },
        to: `/stock/orders/${order.id}`,
        print: async (context) => {
          const [{ purchaseOrderPaper }, detail] = await Promise.all([
            purchaseOrderPapers(),
            fresh(purchaseOrderQueryOptions(slug, order.id)),
          ]);
          return purchaseOrderPaper(detail, context);
        },
      })}
    />
  );
}

/** What suppliers delivered on those orders, each printed as its receipt. */
export function PrintDeliveries({ search }: PrintListProps) {
  const { t } = useTranslation();
  const slug = useActiveSession()?.workspaceSlug;
  const recordNumber = useRecordNumber();
  const fresh = useFreshRecord();
  return (
    <PrintableRecords
      form="delivery"
      query={usePurchaseDeliveries({ search })}
      rowsOf={(page) => page.items}
      describe={(delivery) => ({
        id: delivery.id,
        name: recordNumber("purchase_order", delivery.order.orderNumber),
        about: [
          delivery.supplierName,
          delivery.deliveryNoteNumber !== null && t("forms.deliveryNote", { number: delivery.deliveryNoteNumber }),
        ]
          .filter(Boolean)
          .join(" · "),
        date: delivery.economicDate,
        to: `/stock/orders/${delivery.order.id}`,
        print: async (context) => {
          const [{ deliveryPaper }, order] = await Promise.all([
            purchaseOrderPapers(),
            fresh(purchaseOrderQueryOptions(slug, delivery.order.id)),
          ]);
          const received = order.deliveries.find(({ id }) => id === delivery.id);
          if (received === undefined) throw new Error("DELIVERY_NOT_FOUND");
          return deliveryPaper(order, received, context);
        },
      })}
    />
  );
}
