import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { TransferOrderLineView } from "@routiq/contracts";

/** The lines the sending store cannot give in full today, for a reader who may see its stock. */
export function linesShort(lines: readonly TransferOrderLineView[]): (TransferOrderLineView & { sourceAvailable: number })[] {
  return lines.flatMap((line) =>
    line.sourceAvailable !== null && line.sourceAvailable < line.requestedQuantity
      ? [{ ...line, sourceAvailable: line.sourceAvailable }]
      : [],
  );
}

/** Which items a transfer will not move in full, and what to do about it. */
export function TransferShortage({ title, follow, children }: { title: string; follow: string; children: ReactNode }) {
  return (
    <div
      role="status"
      data-slot="transfer-shortage"
      className="flex gap-2 rounded-lg bg-warning/10 px-3 py-2 text-sm ring-1 ring-warning/30"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning-foreground" aria-hidden />
      <div className="min-w-0 space-y-1">
        <p className="font-semibold">{title}</p>
        <ul className="space-y-0.5 tabular-nums">{children}</ul>
        <p className="text-foreground/80">{follow}</p>
      </div>
    </div>
  );
}
