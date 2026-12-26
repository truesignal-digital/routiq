import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CalendarRange, Lock, Unlock } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PeriodRead } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import {
  DataTable,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableFilterValues,
  type DataTableRowAction,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { mergeImplicitCurrentPeriod } from "@/finance/model.js";
import { MonthsDenied, monthTitle, openMonthLine, PeriodStatusBadge, usePeriodActions } from "@/finance/PeriodActions.js";
import { canManagePeriods, canReopenPeriod } from "@/finance/permissions.js";
import { usePeriods } from "@/finance/usePeriods.js";
import { formatDate } from "@/lib/format.js";

/** Money › Accounting months (#890, #895): the books by month. Each month opens to its own page. */
export function FinancePeriodsScreen() {
  const { t, i18n } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const canManage = canManagePeriods(me?.role, me?.enabledModules);
  const canReopen = canReopenPeriod(me?.role, me?.enabledModules);
  const [filterValues, setFilterValues] = useState<DataTableFilterValues>({});

  const periodsQuery = usePeriods(canManage);
  const currentPeriod = periodsQuery.data?.currentPeriodCode;
  const periods =
    periodsQuery.data === undefined
      ? []
      : mergeImplicitCurrentPeriod(periodsQuery.data.periods, periodsQuery.data.currentPeriodCode);
  const shown = periods.filter((period) => !filterValues["status"] || period.status === filterValues["status"]);
  const { open, dialog } = usePeriodActions(
    (month) => periods.find((period) => period.periodCode === month),
    currentPeriod,
  );

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        columnId: "status",
        type: "select",
        placeholder: t("finance.periods.columns.status"),
        options: [
          { value: "OPEN", label: t("finance.periods.statusOpen") },
          { value: "LOCKED", label: t("finance.periods.closed") },
        ],
      },
    ],
    [t],
  );

  // Every column sorts. `/v1/finance/periods` is unpaginated — the whole list
  // is in memory — so ordering it client-side reorders all of the data, not a
  // loaded prefix. Newest period first is the default view.
  const closeLabel = label("lock-period");
  const columns = useMemo<DataTableColumn<PeriodRead>[]>(() => {
    const line = (period: PeriodRead) =>
      period.status === "OPEN"
        ? openMonthLine(period, period.periodCode === currentPeriod, t)
        : t("finance.periods.since", { date: formatDate(period.lockedAt) });
    const word = (period: PeriodRead) =>
      t(period.status === "OPEN" ? "finance.periods.statusOpen" : "finance.periods.closed");
    return [
      {
        accessorKey: "periodCode",
        header: t("finance.periods.columns.period"),
        enableSorting: true,
        meta: {
          phone: "title",
          label: t("finance.periods.columns.period"),
          exportValue: (period) => monthTitle(period.periodCode, i18n.resolvedLanguage),
        },
        cell: ({ row }) => (
          <span className="font-medium">{monthTitle(row.original.periodCode, i18n.resolvedLanguage)}</span>
        ),
      },
      {
        accessorKey: "status",
        header: t("finance.periods.columns.status"),
        enableSorting: true,
        meta: {
          phone: "meta",
          phoneWrap: true,
          label: t("finance.periods.columns.status"),
          phoneText: (period) =>
            period.status === "OPEN"
              ? line(period) || word(period)
              : t("finance.periods.statusLocked", { date: formatDate(period.lockedAt) }),
          exportValue: word,
        },
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <PeriodStatusBadge status={row.original.status} />
            {line(row.original) !== "" && (
              <span className="text-sm text-muted-foreground">{line(row.original)}</span>
            )}
          </span>
        ),
      },
      {
        accessorKey: "entryCount",
        header: t("finance.periods.columns.entries"),
        enableSorting: true,
        meta: {
          phone: "hidden",
          align: "right",
          label: t("finance.periods.columns.entries"),
          exportValue: (period) => period.entryCount,
        },
        cell: ({ row }) => (
          <span className="tabular-nums">
            {t("finance.periods.entryCount", { count: row.original.entryCount })}
          </span>
        ),
      },
      {
        id: "close",
        header: () => <span className="sr-only">{closeLabel}</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { phone: "status", label: closeLabel, exportValue: false },
        cell: ({ row }) =>
          canManage && row.original.status === "OPEN" && row.original.periodCode !== currentPeriod ? (
            <Button
              type="button"
              variant="outline"
              size="desktop-sm"
              onClick={() => open(row.original.periodCode, "lock")}
            >
              {closeLabel}
            </Button>
          ) : null,
      },
    ];
  }, [canManage, closeLabel, currentPeriod, i18n.resolvedLanguage, open, t]);

  const rowActions = (period: PeriodRead): DataTableRowAction<PeriodRead>[] => {
    // role-config: locking is the period manager's call, reopening the Director's alone.
    if (!canManage) return [];
    if (period.status !== "OPEN") {
      return canReopen
        ? [
            {
              key: "reopen",
              label: label("reopen-period"),
              icon: Unlock,
              onSelect: () => open(period.periodCode, "reopen"),
            },
          ]
        : [];
    }
    // A month that is over has its button on the row; closing the running one is rare.
    if (period.periodCode !== currentPeriod) return [];
    return [{ key: "lock", label: closeLabel, icon: Lock, onSelect: () => open(period.periodCode, "lock") }];
  };

  if (me !== undefined && !canManage) {
    return <MonthsDenied />;
  }
  if (periodsQuery.isPending) return <LoadingState label={t("finance.periods.loading")} />;
  if (periodsQuery.isError) {
    return (
      <ErrorState
        message={t("finance.periods.loadFailed")}
        retryLabel={t("finance.periods.retry")}
        onRetry={() => void periodsQuery.refetch()}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t("finance.periods.intro")}</p>
      <DataTable
        columns={columns}
        data={shown}
        getRowId={(period) => period.periodCode}
        defaultSorting={[{ id: "periodCode", desc: true }]}
        primaryColumn={{ columnId: "periodCode" }}
        onRowClick={(period) =>
          void navigate({ to: "/finance/periods/$periodCode", params: { periodCode: period.periodCode } })
        }
        rowActions={rowActions}
        filters={filters}
        filterValues={filterValues}
        onFilterChange={setFilterValues}
        enableColumnVisibility
        exportAs={{ fileName: t("finance.periods.fileName") }}
        // The periods read is unpaginated, so the page count is real.
        pagination={{ defaultPageSize: 10 }}
        emptyState={
          <EmptyState
            icon={<CalendarRange className="size-7" aria-hidden />}
            message={t(filterValues["status"] ? "finance.periods.noneMatch" : "finance.periods.empty")}
          />
        }
      />
      {dialog}
    </div>
  );
}
