import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TransferOrderListItem, TransferOrderStatus } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

const TONES = {
  WAITING_APPROVAL: "warning",
  APPROVED: "info",
  IN_TRANSIT: "info",
  REJECTED: "danger",
} as const satisfies Record<Exclude<TransferOrderStatus, "COMPLETE" | "CANCELLED">, string>;

type TransferUnits = Pick<TransferOrderListItem, "requestedUnits" | "dispatchedUnits">;

/** Units asked for that the sending store did not send; 0 until the dispatch. */
export function unitsNotSent({ requestedUnits, dispatchedUnits }: TransferUnits): number {
  return dispatchedUnits === null ? 0 : Math.max(0, requestedUnits - dispatchedUnits);
}

/**
 * Where a transfer stands: a chip while someone still has to act, plain words
 * once it is over. One that left short says so, never a plain "Complete".
 */
export function TransferStatusBadge({ transfer }: { transfer: TransferUnits & Pick<TransferOrderListItem, "status"> }) {
  const { t } = useTranslation();
  const { status, requestedUnits, dispatchedUnits } = transfer;
  const words = t(`stock.transfers.status.${status}`);
  const over = status === "COMPLETE" || status === "CANCELLED";
  if (unitsNotSent(transfer) === 0) {
    return over ? (
      <span className="text-sm text-muted-foreground">{words}</span>
    ) : (
      <StatusBadge tone={TONES[status]}>{words}</StatusBadge>
    );
  }
  const short = t("stock.transfers.sentShort", { status: words, sent: dispatchedUnits, requested: requestedUnits });
  if (!over) return <StatusBadge tone={TONES[status]}>{short}</StatusBadge>;
  return (
    <StatusBadge tone="warning" icon={TriangleAlert}>
      {short}
    </StatusBadge>
  );
}
