import { Link } from "@tanstack/react-router";
import { ShoppingCart, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PurchaseExpectedItem } from "@routiq/contracts";
import { useRecordNumber } from "@/lib/record-number.js";
import { cn } from "@/lib/utils";

/**
 * "On order: 4", beside an item that is low or open: what is ordered and not in
 * the store yet. It opens the order when there is only one.
 */
export function OnOrder({
  expected: { expectedQuantity: quantity, orderCount: orders, order },
  asText = false,
  className,
}: {
  expected: PurchaseExpectedItem;
  /** For a place that already opens something else, such as a phone row. */
  asText?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const said = (
    <>
      <ShoppingCart className="me-1 inline size-3.5 shrink-0 align-[-2px]" aria-hidden />
      {orders === 1
        ? t("stock.orders.onOrder.one", { quantity })
        : t("stock.orders.onOrder.several", { quantity, orders })}
    </>
  );
  const look = cn("text-sm whitespace-nowrap tabular-nums", className);
  return order === null || asText ? (
    <span data-slot="on-order" className={asText ? undefined : look}>
      {said}
    </span>
  ) : (
    <Link
      data-slot="on-order"
      to="/stock/orders/$orderId"
      params={{ orderId: order.id }}
      className={cn(look, "font-medium underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground")}
    >
      {said}
    </Link>
  );
}

/** On an order's line: the item is already coming, so this would be a second time. */
export function AlreadyOnOrder({ expected: { expectedQuantity: quantity, orderCount: orders, order } }: { expected: PurchaseExpectedItem }) {
  const { t } = useTranslation();
  const recordNumber = useRecordNumber();
  return (
    <p
      role="status"
      data-slot="already-on-order"
      className="flex gap-2 rounded-lg bg-warning/10 px-3 py-2 text-sm tabular-nums ring-1 ring-warning/30"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-foreground" aria-hidden />
      {order === null
        ? t("stock.orders.form.alreadyOnOrders", { quantity, orders })
        : t("stock.orders.form.alreadyOnOrder", { quantity, number: recordNumber("purchase_order", order.orderNumber) })}
    </p>
  );
}
