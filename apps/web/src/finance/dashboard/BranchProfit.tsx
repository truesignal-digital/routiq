import { useState } from "react";
import { Building } from "lucide-react";
import type { FinanceOverviewResponse, OverviewBranchRow } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { EmptyState } from "@/components/page";
import { MoneyTrace } from "@/finance/money-trace/MoneyTrace.js";
import { formatMoney, profitOrLoss } from "@/lib/format.js";
import { NoEntries } from "./NoEntries.js";
import type { DashboardMode } from "./money-view.js";

const PRIMARY = { columnId: "branch" } as const;

/** With a branch chosen, that branch's row alone. */
export function branchRows(overview: FinanceOverviewResponse, branchId: string | undefined): OverviewBranchRow[] {
  const rows = overview.branches ?? [];
  return branchId === undefined ? rows : rows.filter((row) => row.branchId === branchId);
}

export const hasVehicles = (row: OverviewBranchRow) => row.vehicleCount > 0;

const valueOf = (row: OverviewBranchRow, mode: DashboardMode) =>
  mode === "profit" ? row.vehicleProfitMinor : row.expenseMinor;

export const byBranchValue = (rows: readonly OverviewBranchRow[], mode: DashboardMode) =>
  [...rows].sort((a, b) => valueOf(b, mode) - valueOf(a, mode));

/**
 * The Profit by branch tab: every branch with its vehicles, revenue, expenses
 * and vehicle profit. A branch opens the sum behind its figure, by vehicle.
 */
export function BranchProfitTable({
  overview: { currency, period },
  rows,
  mode,
}: {
  overview: FinanceOverviewResponse;
  rows: readonly OverviewBranchRow[];
  mode: DashboardMode;
}) {
  const { t } = useTranslation();
  const [traced, setTraced] = useState<OverviewBranchRow>();
  const money = (minor: number) => formatMoney(minor, { currency });
  const expenses = (row: OverviewBranchRow) => (row.hasEntries ? money(row.expenseMinor) : t("dashboard.noEntries"));
  const label = (key: string) => t(`dashboard.branches.columns.${key}`);
  const right = (text: string) => () => <span className="block text-right">{text}</span>;
  const columns: DataTableColumn<OverviewBranchRow>[] = [
    {
      id: "branch",
      header: label("branch"),
      meta: { phone: "title", label: label("branch"), phoneText: (row) => row.name, exportValue: (row) => row.name },
      cell: ({ row }) => row.original.name,
    },
    {
      id: "vehicles",
      header: right(label("vehicles")),
      meta: {
        phone: "meta",
        label: label("vehicles"),
        phoneText: (row) => t("dashboard.branches.vehicleCount", { count: row.vehicleCount }),
        exportValue: (row) => row.vehicleCount,
      },
      cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.vehicleCount}</span>,
    },
    ...(mode === "profit"
      ? [
          {
            id: "revenue",
            header: right(label("revenue")),
            meta: { phone: "hidden", label: label("revenue"), exportValue: (row) => (row.hasEntries ? row.revenueMinor : null) },
            cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.hasEntries && money(row.original.revenueMinor)}</span>,
          } satisfies DataTableColumn<OverviewBranchRow>,
        ]
      : []),
    {
      id: "expenses",
      header: right(label("expenses")),
      meta: {
        label: label("expenses"),
        exportValue: (row) => (row.hasEntries ? row.expenseMinor : null),
        ...(mode === "profit" ? { phone: "hidden" } : { phone: "value", phoneText: expenses }),
      },
      cell: ({ row }) =>
        mode === "costs" && !row.original.hasEntries ? (
          <NoEntries />
        ) : (
          <span className="block text-right tabular-nums">{row.original.hasEntries && money(row.original.expenseMinor)}</span>
        ),
    },
    ...(mode === "profit"
      ? [
          {
            id: "profit",
            header: right(label("profit")),
            meta: {
              phone: "value",
              label: label("profit"),
              phoneText: (row: OverviewBranchRow) =>
                row.hasEntries ? profitOrLoss(row.vehicleProfitMinor, { currency }).text : t("dashboard.noEntries"),
              exportValue: (row) => (row.hasEntries ? row.vehicleProfitMinor : null),
            },
            cell: ({ row }) => {
              if (!row.original.hasEntries) return <NoEntries />;
              const result = profitOrLoss(row.original.vehicleProfitMinor, { currency });
              return (
                <span className="block text-right font-semibold tabular-nums">
                  {result.kind === "loss" ? result.text : result.amount}
                </span>
              );
            },
          } satisfies DataTableColumn<OverviewBranchRow>,
        ]
      : []),
  ];
  const sorted = byBranchValue(rows, mode);
  return (
    <>
      <DataTable
        columns={columns}
        data={sorted}
        getRowId={(row) => row.branchId}
        primaryColumn={PRIMARY}
        onRowClick={setTraced}
        exportAs={{
          fileName: `${t(mode === "profit" ? "dataTable.fileNames.branchProfit" : "dataTable.fileNames.branchCosts")}-${period.from}-${period.to}`,
        }}
        emptyState={<EmptyState icon={<Building className="size-7" aria-hidden />} message={t("dashboard.branches.empty")} />}
      />
      {traced !== undefined && (
        <MoneyTrace
          name={traced.name}
          figure={{
            of: mode === "profit" ? "PROFIT" : "EXPENSE",
            by: "VEHICLE",
            vehicleBranchId: traced.branchId,
            from: period.from,
            to: period.to,
          }}
          onClose={() => setTraced(undefined)}
        />
      )}
    </>
  );
}
