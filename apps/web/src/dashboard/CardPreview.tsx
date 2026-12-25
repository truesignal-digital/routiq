import type { ReactNode } from "react";
import type { DashboardCard } from "@routiq/contracts";
import { cn } from "@/lib/utils.js";

/** The shape of the card, not its figures: a made-up amount could be taken for a real one. */
export function CardPreview({ card }: { card: DashboardCard }) {
  return (
    <span aria-hidden className="flex h-14 w-20 shrink-0 flex-col justify-center gap-1 rounded-md border bg-background p-2">
      {DRAWINGS[card]}
    </span>
  );
}

const Ink = ({ className }: { className?: string }) => (
  <span className={cn("block h-1 rounded-[2px] bg-foreground/25", className)} />
);
const Figure = ({ className }: { className?: string }) => (
  <span className={cn("block h-3 rounded-[2px] bg-foreground/60", className)} />
);
const Mark = ({ className }: { className?: string }) => <span className={cn("block rounded-[2px] bg-series-1", className)} />;

const rows = (marked: boolean): ReactNode =>
  [0, 1, 2].map((row) => (
    <span key={row} className="flex items-center gap-1.5">
      {marked && <Mark className="size-2 shrink-0" />}
      <Ink className="flex-1" />
      {!marked && <Ink className="w-4" />}
    </span>
  ));

const bars = (widths: readonly string[]): ReactNode => widths.map((width) => <Mark key={width} className={cn("h-2", width)} />);

const DRAWINGS: Record<DashboardCard, ReactNode> = {
  result: (
    <>
      <Ink className="w-6" />
      <Figure className="w-14" />
      <Ink className="w-10" />
    </>
  ),
  todo: rows(true),
  spending: bars(["w-full", "w-2/3", "w-1/3"]),
  trucks: rows(false),
  months: (
    <span className="flex h-full items-end gap-1">
      {["h-1/2", "h-3/4", "h-2/3", "h-full", "h-5/6"].map((height) => (
        <Mark key={height} className={cn("flex-1", height)} />
      ))}
    </span>
  ),
  latest: rows(false),
  why: (
    <span className="flex h-full items-start gap-1">
      <Figure className="h-full flex-1" />
      <Mark className="h-1/3 flex-1" />
      <Mark className="mt-2 h-1/2 flex-1" />
      <Figure className="mt-3 h-7 flex-1" />
    </span>
  ),
  branches: bars(["w-5/6", "w-1/2"]),
  comingUp: rows(true),
  fleet: (
    <span className="grid grid-cols-2 gap-2">
      {[0, 1].map((tile) => (
        <span key={tile} className="flex flex-col gap-1">
          <Figure />
          <Ink className="w-5" />
        </span>
      ))}
    </span>
  ),
};
