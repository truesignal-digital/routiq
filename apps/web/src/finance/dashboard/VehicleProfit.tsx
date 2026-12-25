import { useState } from "react";
import { Truck } from "lucide-react";
import type { FinanceOverviewResponse, OverviewVehicleRow } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { EmptyState } from "@/components/page";
import { NotRecorded } from "@/components/not-recorded.js";
import { MoneyTrace } from "@/finance/money-trace/MoneyTrace.js";
import { formatCount, formatMoney, profitOrLoss } from "@/lib/format.js";
import { cn } from "@/lib/utils.js";
import { NoEntries } from "./NoEntries.js";
import { companyLines, type DashboardMode } from "./money-view.js";

const PRIMARY = { columnId: "vehicle" } as const;

/**
 * One row per vehicle: trips, km, revenue, expenses and its profit, losses
 * first as the read orders them (dashboards.html, TruckProfitTable). An
 * internal fleet sees what each vehicle cost, the costliest first. A vehicle
 * opens the sum behind its figure.
 */
export function VehicleProfitTable({
  overview,
  rows,
  mode,
}: {
  overview: FinanceOverviewResponse;
  rows: readonly OverviewVehicleRow[];
  mode: DashboardMode;
}) {
  const { t } = useTranslation();
  const [traced, setTraced] = useState<OverviewVehicleRow>();
  const columns = useVehicleColumns(overview, mode);
  return (
    <>
      <DataTable
        columns={columns}
        data={[...rows]}
        getRowId={(row) => row.assetId}
        primaryColumn={PRIMARY}
        onRowClick={setTraced}
        pagination={{ defaultPageSize: 25 }}
        exportAs={{
          fileName: `${t(mode === "profit" ? "dataTable.fileNames.vehicleProfit" : "dataTable.fileNames.vehicleCosts")}-${overview.period.from}-${overview.period.to}`,
        }}
        emptyState={<EmptyState icon={<Truck className="size-7" aria-hidden />} message={t("dashboard.vehicles.empty")} />}
      />
      {traced !== undefined && (
        <MoneyTrace
          name={traced.assetCode}
          figure={{
            of: mode === "profit" ? "PROFIT" : "EXPENSE",
            assetId: traced.assetId,
            from: overview.period.from,
            to: overview.period.to,
          }}
          onClose={() => setTraced(undefined)}
        />
      )}
    </>
  );
}

function useVehicleColumns(overview: FinanceOverviewResponse, mode: DashboardMode): DataTableColumn<OverviewVehicleRow>[] {
  const { t } = useTranslation();
  const currency = overview.currency;
  const money = (minor: number) => formatMoney(minor, { currency });
  const expenses = (row: OverviewVehicleRow) => (row.hasEntries ? money(row.expenseMinor) : t("dashboard.noEntries"));
  const branchName = new Map((overview.branches ?? []).map((branch) => [branch.branchId, branch.name]));
  const tripsKnown = overview.vehicles?.some((row) => row.tripsClosed !== null) ?? false;
  const label = (key: string) => t(`dashboard.vehicles.columns.${key}`);

  const columns: DataTableColumn<OverviewVehicleRow>[] = [
    {
      id: "vehicle",
      header: label("vehicle"),
      meta: {
        phone: "title",
        label: label("vehicle"),
        phoneText: (row) => row.assetCode,
        exportValue: [
          { label: label("vehicle"), value: (row) => row.assetCode },
          { label: t("assets.columns.registration"), value: (row) => row.registrationNumber },
        ],
      },
      cell: ({ row }) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate tabular-nums">{row.original.assetCode}</span>
          {row.original.registrationNumber !== null && (
            <span className="truncate text-xs text-muted-foreground tabular-nums">{row.original.registrationNumber}</span>
          )}
        </span>
      ),
    },
    {
      id: "branch",
      header: label("branch"),
      meta: {
        phone: "meta",
        label: label("branch"),
        phoneText: (row) => branchName.get(row.branchId) ?? null,
        exportValue: (row) => branchName.get(row.branchId) ?? null,
      },
      cell: ({ row }) => branchName.get(row.original.branchId) ?? <NotRecorded />,
    },
  ];
  if (tripsKnown) {
    columns.push(
      {
        id: "trips",
        header: () => <span className="block text-right">{label("trips")}</span>,
        meta: {
          phone: "meta",
          label: label("trips"),
          phoneText: (row) => t("dashboard.vehicles.tripsCount", { count: row.tripsClosed ?? 0 }),
          exportValue: (row) => row.tripsClosed ?? 0,
        },
        cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.tripsClosed ?? 0}</span>,
      },
      {
        id: "km",
        header: () => <span className="block text-right">{label("km")}</span>,
        meta: {
          phone: "hidden",
          label: label("km"),
          exportValue: [
            { label: label("km"), value: recordedKm },
            { label: label("tripsWithoutKm"), value: (row) => row.tripsWithoutKm ?? 0 },
          ],
        },
        cell: ({ row }) => <KmCell row={row.original} />,
      },
    );
  }
  if (mode === "profit") {
    columns.push({
      id: "revenue",
      header: () => <span className="block text-right">{label("revenue")}</span>,
      meta: { phone: "hidden", label: label("revenue"), exportValue: (row) => (row.hasEntries ? row.revenueMinor : null) },
      cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.hasEntries && money(row.original.revenueMinor)}</span>,
    });
  }
  columns.push({
    id: "expenses",
    header: () => <span className="block text-right">{label("expenses")}</span>,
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
  });
  if (mode === "profit") {
    columns.push({
      id: "profit",
      header: () => <span className="block text-right">{label("profit")}</span>,
      meta: {
        phone: "value",
        label: label("profit"),
        phoneText: (row) => (row.hasEntries ? profitOrLoss(row.profitMinor, { currency }).text : t("dashboard.noEntries")),
        exportValue: (row) => (row.hasEntries ? row.profitMinor : null),
      },
      cell: ({ row }) => {
        if (!row.original.hasEntries) return <NoEntries />;
        const result = profitOrLoss(row.original.profitMinor, { currency });
        return (
          <span
            data-slot="vehicle-profit"
            data-kind={result.kind}
            className="block text-right font-semibold tabular-nums"
          >
            {result.kind === "loss" ? result.text : result.amount}
          </span>
        );
      },
    });
  }
  return columns;
}

/** Null when trips closed with no km on their legs: unrecorded, not zero. */
function recordedKm({ distanceKm, tripsClosed }: OverviewVehicleRow): number | null {
  return distanceKm ?? (tripsClosed !== null && tripsClosed > 0 ? null : 0);
}

function KmCell({ row }: { row: OverviewVehicleRow }) {
  const { t } = useTranslation();
  const km = recordedKm(row);
  if (km === null) {
    return (
      <span className="block text-right">
        <NotRecorded />
      </span>
    );
  }
  return (
    <span className="flex flex-col items-end">
      <span className="tabular-nums">{formatCount(km)}</span>
      {row.tripsWithoutKm !== null && row.tripsWithoutKm > 0 && (
        <span className="text-xs text-muted-foreground">
          {t("dashboard.vehicles.tripsWithoutKm", { count: row.tripsWithoutKm })}
        </span>
      )}
    </span>
  );
}

/**
 * Under the vehicle table: all vehicles, company costs, company profit, from
 * the server's parts so the lines add up (dashboards.html, "Company profit =
 * profit of all trucks − company costs"). Parts from the store are in the
 * vehicles' costs already, so their line gives them back and a part used
 * twice is never counted twice. An internal fleet adds its costs.
 */
export function CompanyLinesList({
  overview,
  rows,
  mode,
  branchChosen,
}: {
  overview: FinanceOverviewResponse;
  rows: readonly OverviewVehicleRow[];
  mode: DashboardMode;
  branchChosen: boolean;
}) {
  const { t } = useTranslation();
  const lines = companyLines(overview, rows);
  if (lines === undefined) return null;
  const currency = overview.currency;
  const money = (minor: number) => formatMoney(minor, { currency });
  const pl = (minor: number) => profitOrLoss(minor, { currency }).text;
  const signed = (minor: number) => formatMoney(minor, { currency, sign: { context: "net" } });
  const nothingPosted = overview.counted.postedEntries === 0;
  const ofShown = (value: string) => (rows.some((row) => row.hasEntries) ? value : t("dashboard.noEntries"));
  const partsFromStore = (minor: number) =>
    minor === 0 ? [] : [{ key: "partsFromStore", label: t("dashboard.vehicles.lines.partsFromStore"), value: signed(minor) }];

  const items: { key: string; label: string; value: string; total?: boolean }[] =
    mode === "profit"
      ? [
          {
            key: "vehicles",
            label: t(branchChosen ? "dashboard.vehicles.lines.branchVehicles" : "dashboard.vehicles.lines.allVehicles", {
              count: lines.shownVehicleCount,
            }),
            value: ofShown(pl(lines.shownVehicleProfitMinor)),
          },
          ...(lines.otherVehicleProfitMinor !== 0
            ? [{ key: "other", label: t("dashboard.vehicles.lines.otherVehicles"), value: pl(lines.otherVehicleProfitMinor) }]
            : []),
          ...(lines.revenueWithoutVehicleMinor !== 0
            ? [
                {
                  key: "revenueWithoutVehicle",
                  label: t("dashboard.vehicles.lines.revenueWithoutVehicle"),
                  value: signed(lines.revenueWithoutVehicleMinor),
                },
              ]
            : []),
          { key: "companyCosts", label: t("dashboard.vehicles.lines.companyCosts"), value: signed(-lines.ordinaryCompanyCostsMinor) },
          ...partsFromStore(lines.partsFromStoreMinor),
          {
            key: "companyProfit",
            label: t(lines.companyProfitMinor < 0 ? "dashboard.vehicles.lines.companyLoss" : "dashboard.vehicles.lines.companyProfit"),
            value: nothingPosted
              ? t("finance.overview.change.nothingPosted")
              : profitOrLoss(lines.companyProfitMinor, { currency }).amount,
            total: true,
          },
        ]
      : [
          {
            key: "vehicles",
            label: t(branchChosen ? "dashboard.vehicles.lines.branchVehicleCosts" : "dashboard.vehicles.lines.allVehicleCosts", {
              count: lines.shownVehicleCount,
            }),
            value: ofShown(money(lines.shownVehicleExpenseMinor)),
          },
          ...(lines.otherVehicleExpenseMinor !== 0
            ? [{ key: "other", label: t("dashboard.vehicles.lines.otherVehicleCosts"), value: money(lines.otherVehicleExpenseMinor) }]
            : []),
          { key: "companyCosts", label: t("dashboard.vehicles.lines.companyCostsPlus"), value: money(lines.ordinaryCompanyCostsMinor) },
          ...partsFromStore(-lines.partsFromStoreMinor),
          {
            key: "expenses",
            label: t("dashboard.vehicles.lines.allExpenses"),
            value: nothingPosted ? t("finance.overview.change.nothingPosted") : money(lines.expenseMinor),
            total: true,
          },
        ];

  return (
    <dl data-slot="company-lines" className="flex flex-col rounded-lg bg-muted/50 px-3">
      {items.map((item) => (
        <div
          key={item.key}
          data-slot="company-line"
          data-line={item.key}
          className={cn(
            "flex items-baseline justify-between gap-3 border-b py-2 text-sm last:border-b-0",
            item.total === true ? "font-semibold" : "",
          )}
        >
          <dt className="min-w-0">{item.label}</dt>
          <dd className="m-0 shrink-0 font-semibold tabular-nums">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
