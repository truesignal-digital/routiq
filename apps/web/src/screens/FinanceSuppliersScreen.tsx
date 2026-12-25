import { useMemo } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Store } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SupplierSpendRow } from "@routiq/contracts";
import { DataTable, type DataTableColumn, type DataTableFilter } from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { useWorkspaceMonth } from "@/auth/workspace-day.js";
import { monthsWindow, shiftMonth, windowSearch } from "@/finance/entriesWindow.js";
import { useSupplierSpend } from "@/finance/useSupplierSpend.js";
import { formatMoney, formatMonth, localizedLabel } from "@/lib/format.js";

/** Two years back; a link to an older month adds that month to the choices. */
const MONTHS_OFFERED = 24;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Where a row's amount comes from: its posted expenses of the month, as the ledger lists them. */
export function supplierSpendEntriesSearch(row: SupplierSpendRow, month: string) {
  return {
    supplier: row.supplier?.id ?? ("NONE" as const),
    ...windowSearch(monthsWindow(month)),
    status: "LEDGER" as const,
    direction: "EXPENSE" as const,
  };
}

/**
 * Money › By supplier (#754): what the company spent with each supplier in a
 * month, as the server sums it (posted expenses, cancellations subtracting),
 * largest first and the entries naming no supplier last. Each row opens its
 * entries; the total line is the server's own, so it equals the rows and the
 * ledger to the franc.
 */
export function FinanceSuppliersScreen() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const thisMonth = useWorkspaceMonth();
  const search = useSearch({ strict: false }) as { month?: unknown };
  const month = typeof search.month === "string" && MONTH.test(search.month) ? search.month : thisMonth;
  const report = useSupplierSpend(month);
  const locale = i18n.resolvedLanguage;
  const currency = report.data?.currency ?? "XAF";

  const go = (next: string) =>
    void navigate({ to: "/finance/suppliers", search: next === thisMonth ? {} : { month: next }, replace: true });

  const columns = useMemo<DataTableColumn<SupplierSpendRow>[]>(
    () => [
      {
        id: "supplier",
        header: t("finance.suppliers.columns.supplier"),
        meta: {
          phone: "title",
          label: t("finance.suppliers.columns.supplier"),
          exportValue: (row) => row.supplier?.displayName ?? t("finance.suppliers.notLinked"),
        },
        cell: ({ row }) => (
          <Link
            to="/finance/entries"
            search={supplierSpendEntriesSearch(row.original, month)}
            className="font-medium underline-offset-4 hover:underline"
          >
            {row.original.supplier?.displayName ?? t("finance.suppliers.notLinked")}
          </Link>
        ),
      },
      {
        id: "kind",
        header: t("suppliers.fields.kind"),
        meta: {
          phone: "meta",
          label: t("suppliers.fields.kind"),
          exportValue: (row) => (row.supplier === null ? null : localizedLabel(row.supplier.type, i18n.language)),
        },
        cell: ({ row }) =>
          row.original.supplier === null ? (
            <span className="text-muted-foreground">{t("finance.suppliers.notLinkedHint")}</span>
          ) : (
            localizedLabel(row.original.supplier.type, i18n.language)
          ),
      },
      {
        id: "entryCount",
        header: t("finance.suppliers.columns.entries"),
        meta: {
          phone: "meta",
          align: "right",
          label: t("finance.suppliers.columns.entries"),
          exportValue: (row) => row.entryCount,
        },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {t("finance.suppliers.entryCount", { count: row.original.entryCount })}
          </span>
        ),
      },
      {
        id: "amount",
        header: t("finance.suppliers.columns.amount"),
        meta: {
          phone: "value",
          align: "right",
          label: t("finance.suppliers.columns.amount"),
          exportValue: (row) => row.amountMinor,
        },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">
            {formatMoney(row.original.amountMinor, { currency })}
          </span>
        ),
      },
    ],
    [t, i18n.language, month, currency],
  );

  const filters = useMemo<DataTableFilter[]>(() => {
    const recent = Array.from({ length: MONTHS_OFFERED }, (_, back) => shiftMonth(thisMonth, -back));
    return [
      {
        columnId: "month",
        type: "select",
        placeholder: t("finance.suppliers.monthLabel"),
        defaultValue: thisMonth,
        options: (recent.includes(month) ? recent : [month, ...recent]).map((value) => ({
          value,
          label: formatMonth(value, locale),
        })),
      },
    ];
  }, [t, month, thisMonth, locale]);

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        columns={columns}
        data={report.data?.rows ?? []}
        getRowId={(row) => row.supplier?.id ?? "NONE"}
        filters={filters}
        filterValues={month === thisMonth ? {} : { month }}
        onFilterChange={(values) => go(values["month"] ?? thisMonth)}
        exportAs={{ fileName: `${t("dataTable.fileNames.supplierSpend")}-${month}` }}
        emptyState={
          report.isError ? (
            <ErrorState
              message={t("finance.suppliers.loadFailed")}
              retryLabel={t("finance.entries.retry")}
              onRetry={() => void report.refetch()}
            />
          ) : report.isPending ? (
            <LoadingState label={t("finance.suppliers.loading")} />
          ) : (
            <EmptyState icon={<Store className="size-7" aria-hidden />} message={t("finance.suppliers.empty")} />
          )
        }
      />
      {report.data !== undefined && report.data.rows.length > 0 && (
        <div
          data-slot="supplier-spend-total"
          className="flex items-center justify-between gap-4 rounded-lg border px-4 py-3 font-semibold"
        >
          <span>{t("finance.suppliers.total")}</span>
          <span className="tabular-nums whitespace-nowrap">
            {formatMoney(report.data.totalMinor, { currency })}
          </span>
        </div>
      )}
    </div>
  );
}
