import { Link } from "@tanstack/react-router";
import { ShoppingCart, TriangleAlert } from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { PurchaseExpectedItem } from "@routiq/contracts";
import { useRecordNumber } from "@/lib/record-number.js";
import { cn } from "@/lib/utils";

/**
 * "On order: 4 · To approve: 6", as text. An order nobody approved yet is not
 * on its way, so it is never counted as "on order".
 */
export function onOrderText(t: TFunction, expected: PurchaseExpectedItem): string {
  const { toApproveQuantity: toApprove, orderCount: orders } = expected;
  const ordered = expected.expectedQuantity - toApprove;
  const parts = [
    ...(ordered > 0 ? [t("stock.orders.onOrder.one", { quantity: ordered })] : []),
    ...(toApprove > 0 ? [t("stock.orders.onOrder.toApprove", { quantity: toApprove })] : []),
  ].join(" · ");
  return orders === 1 ? parts : t("stock.orders.onOrder.several", { parts, orders });
}

/**
 * Beside an item that is low or open: what is ordered and not in the store
 * yet, and what still waits for approval. It opens the order when there is
 * only one.
 */
export function OnOrder({
  expected,
  asText = false,
  className,
}: {
  expected: PurchaseExpectedItem;
  /** For a place that already opens something else, such as a phone row. */
  asText?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const { order } = expected;
  const said = (
    <>
      <ShoppingCart className="me-1 inline size-3.5 shrink-0 align-[-2px]" aria-hidden />
      {onOrderText(t, expected)}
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
export function AlreadyOnOrder({ expected }: { expected: PurchaseExpectedItem }) {
  const { orderCount: orders, order } = expected;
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
        ? t("stock.orders.form.alreadyOnOrders", { said: onOrderText(t, { ...expected, orderCount: 1 }), orders })
        : t("stock.orders.form.alreadyOnOrder", {
            said: onOrderText(t, expected),
            number: recordNumber("purchase_order", order.orderNumber),
          })}
    </p>
  );
}
