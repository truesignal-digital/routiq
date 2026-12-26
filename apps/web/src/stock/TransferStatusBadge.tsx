import { Ban, CircleCheck, CircleX, Clock, PackageOpen, TriangleAlert, Truck, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TransferOrderListItem, TransferOrderStatus } from "@routiq/contracts";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

const LOOKS = {
  WAITING_APPROVAL: { tone: "warning", icon: Clock },
  APPROVED: { tone: "info", icon: PackageOpen },
  IN_TRANSIT: { tone: "info", icon: Truck },
  COMPLETE: { tone: "success", icon: CircleCheck },
  REJECTED: { tone: "danger", icon: CircleX },
  CANCELLED: { tone: "neutral", icon: Ban },
} as const satisfies Record<TransferOrderStatus, { tone: StatusBadgeTone; icon: LucideIcon }>;

type TransferUnits = Pick<TransferOrderListItem, "requestedUnits" | "dispatchedUnits">;

/** Units asked for that the sending store did not send; 0 until the dispatch. */
export function unitsNotSent({ requestedUnits, dispatchedUnits }: TransferUnits): number {
  return dispatchedUnits === null ? 0 : Math.max(0, requestedUnits - dispatchedUnits);
}

type TransferState = TransferUnits & Pick<TransferOrderListItem, "status">;

/** One that left short says so, never a plain "Complete". */
export function transferStatusText(transfer: TransferState, t: ReturnType<typeof useTranslation>["t"]): string {
  const words = t(`stock.transfers.status.${transfer.status}`);
  return unitsNotSent(transfer) === 0
    ? words
    : t("stock.transfers.sentShort", { status: words, sent: transfer.dispatchedUnits, requested: transfer.requestedUnits });
}

/** Where a transfer stands. */
export function TransferStatusBadge({ transfer }: { transfer: TransferState }) {
  const { t } = useTranslation();
  const short = transfer.status === "COMPLETE" && unitsNotSent(transfer) > 0;
  const { tone, icon } = short ? { tone: "warning" as const, icon: TriangleAlert } : LOOKS[transfer.status];
  return (
    <StatusBadge tone={tone} icon={icon}>
      {transferStatusText(transfer, t)}
    </StatusBadge>
  );
}
