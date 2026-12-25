import { useState } from "react";
import { Building } from "lucide-react";
import type { FinanceOverviewResponse, OverviewBranchRow } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { EmptyState } from "@/components/page";
import { MoneyTrace } from "@/finance/money-trace/MoneyTrace.js";
import type { DashboardMode } from "./money-view.js";
import { useAmounts } from "./useAmounts.js";

const PRIMARY = { columnId: "branch" } as const;

/** With a branch chosen, that branch's row alone. */
export function branchRows(overview: FinanceOverviewResponse, branchId: string | undefined): OverviewBranchRow[] {
  const rows = overview.branches ?? [];
  return branchId === undefined ? rows : rows.filter((row) => row.branchId === branchId);
}

const valueOf = (row: OverviewBranchRow, mode: DashboardMode) =>
  mode === "profit" ? row.vehicleProfitMinor : row.expenseMinor;

/**
 * The Profit by branch tab: every branch with its vehicles, revenue, expenses
 * and vehicle profit. A branch opens the sum behind its figure, by vehicle.
 */
export function BranchProfitTable({
  overview,
  rows,
  mode,
}: {
  overview: FinanceOverviewResponse;
  rows: readonly OverviewBranchRow[];
  mode: DashboardMode;
}) {
  const { t } = useTranslation();
  const [traced, setTraced] = useState<OverviewBranchRow>();
  const { money, result, underProfit } = useAmounts(overview);
  const label = (key: string) => t(`dashboard.branches.columns.${key}`);
  const right = (text: string) => () => <span className="block text-right">{text}</span>;
  const columns: DataTableColumn<OverviewBranchRow>[] = [
    {
      id: "branch",
      header: label("branch"),
      meta: { phone: "title", label: label("branch"), phoneText: (row) => row.name },
      cell: ({ row }) => row.original.name,
    },
    {
      id: "vehicles",
      header: right(label("vehicles")),
      meta: {
        phone: "meta",
        label: label("vehicles"),
        phoneText: (row) => t("dashboard.branches.vehicleCount", { count: row.vehicleCount }),
      },
      cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.vehicleCount}</span>,
    },
    ...(mode === "profit"
      ? [
          {
            id: "revenue",
            header: right(label("revenue")),
            meta: { phone: "hidden", label: label("revenue") },
            cell: ({ row }) => <span className="block text-right tabular-nums">{money(row.original.revenueMinor)}</span>,
          } satisfies DataTableColumn<OverviewBranchRow>,
        ]
      : []),
    {
      id: "expenses",
      header: right(label("expenses")),
      meta:
        mode === "profit"
          ? { phone: "hidden", label: label("expenses") }
          : { phone: "value", label: label("expenses"), phoneText: (row) => money(row.expenseMinor) },
      cell: ({ row }) => <span className="block text-right tabular-nums">{money(row.original.expenseMinor)}</span>,
    },
    ...(mode === "profit"
      ? [
          {
            id: "profit",
            header: right(label("profit")),
            meta: {
              phone: "value",
              label: label("profit"),
              phoneText: (row: OverviewBranchRow) => result(row.vehicleProfitMinor),
            },
            cell: ({ row }) => (
              <span className="block text-right font-semibold tabular-nums">
                {underProfit(row.original.vehicleProfitMinor)}
              </span>
            ),
          } satisfies DataTableColumn<OverviewBranchRow>,
        ]
      : []),
  ];
  const sorted = [...rows].sort((a, b) => valueOf(b, mode) - valueOf(a, mode));
  return (
    <>
      <DataTable
        columns={columns}
        data={sorted}
        getRowId={(row) => row.branchId}
        primaryColumn={PRIMARY}
        onRowClick={setTraced}
        emptyState={<EmptyState icon={<Building className="size-7" aria-hidden />} message={t("dashboard.branches.empty")} />}
      />
      {traced !== undefined && (
        <MoneyTrace
          name={traced.name}
          figure={{
            of: mode === "profit" ? "PROFIT" : "EXPENSE",
            by: "VEHICLE",
            vehicleBranchId: traced.branchId,
            from: overview.period.from,
            to: overview.period.to,
          }}
          onClose={() => setTraced(undefined)}
        />
      )}
    </>
  );
}
