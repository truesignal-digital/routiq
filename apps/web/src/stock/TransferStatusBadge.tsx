import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TransferOrderListItem, TransferOrderStatus } from "@routiq/contracts";
import { StatusBadge } from "@/components/status-badge.js";

const TONES = {
  WAITING_APPROVAL: "warning",
  APPROVED: "info",
  IN_TRANSIT: "info",
  COMPLETE: "success",
  REJECTED: "danger",
  CANCELLED: "neutral",
} as const satisfies Record<TransferOrderStatus, string>;

type TransferUnits = Pick<TransferOrderListItem, "requestedUnits" | "dispatchedUnits">;

/** Units asked for that the sending store did not send; 0 until the dispatch. */
export function unitsNotSent({ requestedUnits, dispatchedUnits }: TransferUnits): number {
  return dispatchedUnits === null ? 0 : Math.max(0, requestedUnits - dispatchedUnits);
}

/** Where a transfer stands; one that left short says so, never a plain "Complete". */
export function TransferStatusBadge({ transfer }: { transfer: TransferUnits & Pick<TransferOrderListItem, "status"> }) {
  const { t } = useTranslation();
  const { status, requestedUnits, dispatchedUnits } = transfer;
  const words = t(`stock.transfers.status.${status}`);
  if (unitsNotSent(transfer) === 0) return <StatusBadge tone={TONES[status]}>{words}</StatusBadge>;
  const short = t("stock.transfers.sentShort", { status: words, sent: dispatchedUnits, requested: requestedUnits });
  if (status !== "COMPLETE") return <StatusBadge tone={TONES[status]}>{short}</StatusBadge>;
  return (
    <StatusBadge tone="warning" icon={TriangleAlert}>
      {short}
    </StatusBadge>
  );
}
