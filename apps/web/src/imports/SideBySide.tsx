import { NotRecorded } from "@/components/not-recorded.js";
import { cn } from "@/lib/utils";

export interface SideBySideRow {
  key: string;
  label: string;
  left: string;
  right: string | null;
  /** The two were meant to be equal and are not. */
  wrong?: boolean;
}

const GRID = "grid grid-cols-2 gap-x-3 px-4 sm:grid-cols-3";

/** Two values for each field. On a phone the field sits above them, so an amount keeps its whole width. */
export function SideBySide({
  title,
  left,
  right,
  rows,
  hook,
}: {
  title: string;
  left: string;
  right: string;
  rows: readonly SideBySideRow[];
  /** `data-<hook>` names each row for tests and verify flows. */
  hook?: string;
}) {
  return (
    <div role="table" aria-label={title} className="overflow-hidden rounded-xl border border-border bg-card text-sm">
      <div role="row" className={cn(GRID, "border-b border-border bg-muted/40 py-2")}>
        <span role="columnheader" className="col-span-2 font-medium tabular-nums sm:col-span-1">{title}</span>
        <span role="columnheader" className="text-muted-foreground">{left}</span>
        <span role="columnheader" className="text-muted-foreground">{right}</span>
      </div>
      {rows.map((row) => (
        <div role="row" key={row.key} {...(hook === undefined ? {} : { [`data-${hook}`]: row.key })} className={cn(GRID, "border-b border-border py-2 last:border-b-0")}>
          <span role="rowheader" className="col-span-2 text-xs text-muted-foreground sm:col-span-1">{row.label}</span>
          <span role="cell" className="tabular-nums break-words">{row.left}</span>
          <span role="cell" className={cn("font-medium tabular-nums break-words", row.wrong === true && "text-destructive")}>{row.right ?? <NotRecorded />}</span>
        </div>
      ))}
    </div>
  );
}
