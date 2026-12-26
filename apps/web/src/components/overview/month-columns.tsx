import { useState } from "react";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { ChartViewToggle } from "./chart-view-toggle.js";

export interface MonthColumn {
  key: string;
  /** Under the column ("Oct"). */
  label: string;
  /** The month in full, for the table view ("October 2026"). */
  month: string;
  value: number;
  /** The figure as the column writes it above itself. */
  valueText: string;
  /**
   * The column in words, for a screen reader and the hover; a partial month
   * says so ("October (so far): 4 truck-days").
   */
  description: string;
  /** Counted to today: drawn lighter, with a dashed edge. */
  partial?: boolean;
}

/** Twelve months do not fit a phone: it opens on the latest ones. */
const showLatest = (list: HTMLOListElement | null) => {
  if (list !== null) list.scrollLeft = list.scrollWidth;
};

/**
 * Is it getting longer? (dashboards.html#maintenance, days off the road per
 * month): one column per month, oldest first, its figure above it. A partial
 * month is drawn lighter with a dashed edge and says so in its words. A month
 * opens what it was counted from, in the chart and in the table, which lists
 * the months newest first.
 */
export function MonthColumns({
  columns,
  monthHeader,
  valueHeader,
  onOpen,
  className,
}: {
  columns: readonly MonthColumn[];
  /** The table view's column names. */
  monthHeader: string;
  valueHeader: string;
  onOpen: (column: MonthColumn) => void;
  className?: string;
}) {
  const isMobile = useIsMobile();
  const [view, setView] = useState<"chart" | "table">("chart");
  const scale = Math.max(1, ...columns.map((column) => column.value));

  return (
    <div data-slot="month-columns" className={cn("flex flex-col gap-2", className)}>
      {!isMobile && view === "table" ? (
        <MonthTable columns={columns} monthHeader={monthHeader} valueHeader={valueHeader} onOpen={onOpen} />
      ) : (
        <ol ref={showLatest} className="relative flex h-44 gap-1 overflow-x-auto">
          {columns.map((column) => (
            <li
              key={column.key}
              data-slot="month-column"
              data-partial={column.partial ? "" : undefined}
              className="min-w-11 flex-1 sm:min-w-8"
            >
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={column.description}
                title={column.description}
                onClick={() => onOpen(column)}
                className="group/month flex h-full w-full flex-col items-center gap-1 rounded-md outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span aria-hidden className="flex min-h-0 w-full flex-1 flex-col items-center justify-end gap-1">
                  <span className="text-[11px] font-semibold tabular-nums text-muted-foreground">{column.valueText}</span>
                  <span
                    className={cn(
                      "w-full rounded-t-[3px]",
                      column.partial ? "border border-b-0 border-dashed border-chart-3 bg-chart-2/40" : "bg-chart-2",
                    )}
                    style={{ height: `${(column.value / scale) * 100}%` }}
                  />
                </span>
                <span
                  aria-hidden
                  className="mb-1 text-xs whitespace-nowrap underline decoration-foreground/40 underline-offset-4 group-hover/month:decoration-foreground"
                >
                  {column.label}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {!isMobile && <ChartViewToggle view={view} onChange={setView} />}
    </div>
  );
}

function MonthTable({
  columns,
  monthHeader,
  valueHeader,
  onOpen,
}: {
  columns: readonly MonthColumn[];
  monthHeader: string;
  valueHeader: string;
  onOpen: (column: MonthColumn) => void;
}) {
  const tableColumns: DataTableColumn<MonthColumn>[] = [
    {
      id: "month",
      header: monthHeader,
      meta: { phone: "title", label: monthHeader },
      cell: ({ row }) => row.original.month,
    },
    {
      id: "value",
      header: valueHeader,
      meta: { phone: "value", label: valueHeader, phoneText: (row) => row.valueText },
      cell: ({ row }) => <span className="tabular-nums">{row.original.valueText}</span>,
    },
  ];
  return (
    <DataTable
      columns={tableColumns}
      data={[...columns].reverse()}
      getRowId={(row) => row.key}
      primaryColumn={{ columnId: "month" }}
      onRowClick={onOpen}
      exportAs="not-a-list"
    />
  );
}
