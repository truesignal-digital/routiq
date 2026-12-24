import { useTranslation } from "react-i18next";
import type { StockMovementListItem } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

/**
 * What is out of the ordinary about a movement: cancelled, items that came
 * back, or a store left below zero. An ordinary movement shows nothing.
 */
export function MovementState({
  row,
}: {
  row: Pick<StockMovementListItem, "kind" | "quantity" | "returnedQuantity" | "reversedByMovementId" | "flags">;
}) {
  const { t } = useTranslation();
  const returned = row.returnedQuantity ?? 0;
  const cancelled = row.kind === "RECEIPT" && row.reversedByMovementId !== null;
  const negative = row.flags.includes("NEGATIVE_BALANCE");
  if (!cancelled && !negative && returned === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {cancelled && <StatusBadge tone="danger">{t("stock.receipts.status.reversed")}</StatusBadge>}
      {returned > 0 && (
        <StatusBadge tone="neutral" icon={null}>
          {returned >= -row.quantity
            ? t("stock.issues.status.allReturned")
            : t("stock.issues.status.partlyReturned", { returned })}
        </StatusBadge>
      )}
      {negative && <StatusBadge tone="warning">{t("stock.receipts.status.negative")}</StatusBadge>}
    </span>
  );
}
