import { TriangleAlert, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { StockMovementListItem } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

type StateRow = Pick<StockMovementListItem, "kind" | "quantity" | "returnedQuantity" | "reversedByMovementId" | "flags">;
type Translate = ReturnType<typeof useTranslation>["t"];

const isCancelled = (row: StateRow) => row.kind === "RECEIPT" && row.reversedByMovementId !== null;

function returnedText({ quantity, returnedQuantity }: StateRow, t: Translate): string | undefined {
  const returned = returnedQuantity ?? 0;
  if (returned === 0) return undefined;
  return returned >= -quantity ? t("stock.issues.status.allReturned") : t("stock.issues.status.partlyReturned", { returned });
}

/** The same words, for the exported file. */
export function movementStateText(row: StateRow, t: Translate): string[] {
  const returned = returnedText(row, t);
  return [
    ...(isCancelled(row) ? [t("stock.receipts.status.reversed")] : []),
    ...(returned === undefined ? [] : [returned]),
    ...(row.flags.includes("NEGATIVE_BALANCE") ? [t("stock.receipts.status.negative")] : []),
  ];
}

/**
 * What is out of the ordinary about a movement: cancelled, items that came
 * back, or a store left below zero. An ordinary movement shows nothing.
 */
export function MovementState({ row }: { row: StateRow }) {
  const { t } = useTranslation();
  const returned = returnedText(row, t);
  const cancelled = isCancelled(row);
  const negative = row.flags.includes("NEGATIVE_BALANCE");
  if (!cancelled && !negative && returned === undefined) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {cancelled && <StatusBadge tone="danger">{t("stock.receipts.status.reversed")}</StatusBadge>}
      {returned !== undefined && (
        <StatusBadge tone="neutral" icon={Undo2}>
          {returned}
        </StatusBadge>
      )}
      {negative && <StatusBadge tone="danger" icon={TriangleAlert}>{t("stock.receipts.status.negative")}</StatusBadge>}
    </span>
  );
}
