import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface ProfitBarRow {
  key: string;
  label: string;
  /** Signed: below zero is a loss. */
  value: number;
  /** One short line under the label ("3 trips · 1 200 km"). */
  detail?: ReactNode;
}

/**
 * Which earn, which lose? (dashboards.html, ProfitBars): one signed bar per
 * row from a shared zero line, losses to the left in the destructive tone,
 * profits to the right. Losses come first, so the rows that need someone are
 * never the ones folded away. The figure is written on every row in words
 * (`format`), so the colour is never alone and the list is its own table.
 */
export function ProfitBars({
  rows,
  format,
  maxRows = 8,
  moreLabel,
  openRow,
  className,
}: {
  rows: readonly ProfitBarRow[];
  format: (value: number) => string;
  maxRows?: number;
  /** Says how many rows were left out ("4 more trucks"); shown only when some were. */
  moreLabel?: (count: number) => ReactNode;
  /** Wraps a row in what opens the sum behind it. */
  openRow?: ((row: ProfitBarRow, line: ReactNode) => ReactNode) | undefined;
  className?: string;
}) {
  const sorted = [...rows].sort((a, b) => a.value - b.value || a.label.localeCompare(b.label));
  const shown = sorted.slice(0, maxRows);
  const hidden = sorted.length - shown.length;
  const scale = Math.max(1, ...shown.map((row) => Math.abs(row.value)));
  const hasLoss = shown.some((row) => row.value < 0);
  // Without a loss the zero line sits at the left edge and every bar runs right.
  const zero = hasLoss ? 50 : 0;
  const span = hasLoss ? 50 : 100;

  return (
    <div data-slot="profit-bars" className={cn("flex flex-col gap-3", className)}>
      <ul className="flex flex-col gap-3">
        {shown.map((row) => {
          const width = (Math.abs(row.value) / scale) * span;
          const line = (
            <span className="flex flex-col gap-1.5">
              <span className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  <span className="font-medium">{row.label}</span>
                  {row.detail !== undefined && (
                    <span className="ms-2 text-xs text-muted-foreground">{row.detail}</span>
                  )}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-right font-semibold tabular-nums",
                    row.value < 0 && "text-destructive",
                  )}
                >
                  {format(row.value)}
                </span>
              </span>
              <span className="relative block h-2.5" aria-hidden>
                {hasLoss && <span className="absolute -inset-y-1 left-1/2 w-px bg-border" />}
                <span
                  className={cn(
                    "absolute inset-y-0 rounded-[3px]",
                    row.value < 0 ? "bg-destructive/70" : "bg-chart-2",
                  )}
                  style={
                    row.value < 0
                      ? { left: `${zero - width}%`, width: `${width}%` }
                      : { left: `${zero}%`, width: `${width}%` }
                  }
                />
              </span>
            </span>
          );
          return (
            <li key={row.key} data-slot="profit-bars-row" data-loss={row.value < 0 ? "" : undefined}>
              {openRow === undefined ? line : openRow(row, line)}
            </li>
          );
        })}
      </ul>
      {hidden > 0 && moreLabel !== undefined && (
        <p className="text-xs text-muted-foreground">{moreLabel(hidden)}</p>
      )}
    </div>
  );
}
