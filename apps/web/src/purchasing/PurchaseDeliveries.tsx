import type { ReactNode } from "react";
import { PackageCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PurchaseDeliveryView, PurchaseOrderDetail } from "@routiq/contracts";
import { EmptyState } from "@/components/page";
import { PrintButton } from "@/print/PrintButton.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { unitWord } from "../stock/unit-word.js";
import { purchaseOrderPapers } from "./papers.js";

/** Every delivery against one order, newest first: what went into the store, and what did not and why. */
export function PurchaseDeliveries({ order }: { order: PurchaseOrderDetail }) {
  const { t } = useTranslation();
  if (order.deliveries.length === 0) {
    return <EmptyState icon={<PackageCheck className="size-7" aria-hidden />} message={t("stock.orders.deliveries.empty")} />;
  }
  return (
    <ol data-slot="order-deliveries" className="flex flex-col gap-3">
      {order.deliveries.map((delivery) => (
        <DeliveryCard key={delivery.id} delivery={delivery} order={order} />
      ))}
    </ol>
  );
}

function DeliveryCard({ delivery, order }: { delivery: PurchaseDeliveryView; order: PurchaseOrderDetail }) {
  const { t } = useTranslation();
  const quantity = ({ item, quantity: count }: { item: { unit: string }; quantity: number }) =>
    t("stock.count.quantityUnit", { quantity: count, unit: unitWord(t, item.unit, count) });
  const facts = [
    t("stock.orders.deliveries.by", { name: delivery.receivedBy.displayName ?? t("history.actor.unknown") }),
    ...(delivery.deliveryNoteNumber === null
      ? []
      : [t("stock.orders.deliveries.note", { number: delivery.deliveryNoteNumber })]),
  ];
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div>
          <h3 className="font-semibold">
            {t("stock.orders.deliveries.title", { date: formatDate(delivery.economicDate) })}
          </h3>
          <p className="text-xs text-muted-foreground">{facts.join(" · ")}</p>
        </div>
        <span className="font-semibold tabular-nums">{formatMoney(delivery.valueMinor, { currency: order.currency })}</span>
      </div>
      {delivery.accepted.length > 0 && (
        <DeliveredItems title={t("stock.orders.deliveries.accepted")}>
          {delivery.accepted.map((line) => (
            <li key={line.movementId} className="flex justify-between gap-4">
              <span className="min-w-0 break-words">{line.item.name}</span>
              <span className="shrink-0 tabular-nums">{quantity(line)}</span>
            </li>
          ))}
        </DeliveredItems>
      )}
      {delivery.refused.length > 0 && (
        <DeliveredItems title={t("stock.orders.deliveries.refused")}>
          {delivery.refused.map((line, index) => (
            <li key={index} className="flex justify-between gap-4">
              <span className="min-w-0 break-words">
                {line.item.name} · {t(`stock.orders.refusal.${line.reason}`)}
              </span>
              <span className="shrink-0 tabular-nums">{quantity(line)}</span>
            </li>
          ))}
        </DeliveredItems>
      )}
      <div>
        <PrintButton
          label={t("stock.orders.deliveries.print")}
          build={async (context) => (await purchaseOrderPapers()).deliveryPaper(order, delivery, context)}
        />
      </div>
    </li>
  );
}

function DeliveredItems({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  );
}
