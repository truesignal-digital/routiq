import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PurchaseOrderListItem, PurchaseOrderStatus } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

const TONES = {
  WAITING_APPROVAL: "warning",
  APPROVED: "info",
  REJECTED: "danger",
} as const satisfies Record<Exclude<PurchaseOrderStatus, "CANCELLED">, string>;

/**
 * Where the order stands; once goods arrive, how much of it is in the store.
 * A chip while someone still has to act, plain words once it is over.
 */
export function PurchaseOrderStatusBadge({
  order: { status, delivery },
}: {
  order: Pick<PurchaseOrderListItem, "status" | "delivery">;
}) {
  const { t } = useTranslation();
  if (delivery === "COMPLETE") return <Over>{t("stock.orders.delivery.COMPLETE")}</Over>;
  if (delivery === "PARTIAL") return <StatusBadge tone="info">{t("stock.orders.delivery.PARTIAL")}</StatusBadge>;
  if (status === "CANCELLED") return <Over>{t("stock.orders.status.CANCELLED")}</Over>;
  return <StatusBadge tone={TONES[status]}>{t(`stock.orders.status.${status}`)}</StatusBadge>;
}

function Over({ children }: { children: ReactNode }) {
  return <span className="text-sm text-muted-foreground">{children}</span>;
}
