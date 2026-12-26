import { useMemo } from "react";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LIST_LIMIT_DEFAULT } from "@routiq/contracts";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { NotRecorded } from "@/components/not-recorded.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { everyRow, exportDay } from "@/components/table-export.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import type { Paper, PaperContext } from "@/print/paper.js";
import { PrintButton } from "@/print/PrintButton.js";
import { BranchScopedEmptyState } from "@/shell/BranchScopeNotices.js";
import type { PrintFormKey } from "./keys.js";

/** One record as its line says it: enough to tell it from the next one, and how it is printed. */
export interface PrintableRecord {
  id: string;
  /** Its number, or its name when it has none. */
  name: string;
  about: string | null;
  /** The day the paper carries. */
  date: string | null;
  amount?: { minor: number; currency: string } | undefined;
  /** Its page, when it has one the viewer opens. */
  to?: string | undefined;
  print: (context: PaperContext) => Promise<Paper>;
}

const SEARCH = ["search"] as const;

/**
 * The records behind one form of the Forms page (#942), the latest first: the
 * same columns for every form, and a Print button on each line, so nobody has
 * to know where the record lives. A module's list gives its own read and says
 * each row in these words.
 */
export function PrintableRecords<TPage, TRow>({
  form,
  query,
  rowsOf,
  describe,
  amounts = false,
}: {
  form: PrintFormKey;
  query: UseInfiniteQueryResult<InfiniteData<TPage>>;
  rowsOf: (page: TPage) => readonly TRow[];
  describe: (row: TRow) => PrintableRecord;
  /** The records are money: a column for how much. */
  amounts?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const navigate = useNavigate();
  const [filterValues, setFilterValues] = useUrlFilters(SEARCH);
  const rows = query.data?.pages.flatMap((page) => rowsOf(page).map(describe)) ?? [];
  const searched = filterValues.search !== undefined;

  // The rows carry their own print, so a refetch never remounts a button that is busy printing.
  const columns = useMemo<DataTableColumn<PrintableRecord>[]>(() => {
    const amountText = ({ amount }: PrintableRecord) =>
      amount === undefined ? null : formatMoney(amount.minor, { currency: amount.currency, locale });
    return [
      {
        id: "document",
        header: t("forms.columns.document"),
        meta: { phone: "title", label: t("forms.columns.document"), exportValue: (row) => row.name },
        cell: ({ row }) => <span className="block min-w-32 font-medium whitespace-normal tabular-nums">{row.original.name}</span>,
      },
      {
        id: "about",
        header: t("forms.columns.about"),
        meta: { phone: "meta", phoneOrder: 2, label: t("forms.columns.about"), exportValue: (row) => row.about },
        cell: ({ row }) =>
          row.original.about === null ? <NotRecorded /> : <span className="block min-w-32 whitespace-normal">{row.original.about}</span>,
      },
      {
        id: "date",
        header: t("forms.columns.date"),
        meta: { phone: "meta", phoneOrder: 1, label: t("forms.columns.date"), exportValue: (row) => exportDay(row.date) },
        cell: ({ row }) =>
          row.original.date === null ? (
            <NotRecorded />
          ) : (
            <span className="whitespace-nowrap">{formatDate(row.original.date, locale, "short")}</span>
          ),
      },
      ...(amounts
        ? [
            {
              id: "amount",
              header: t("forms.columns.amount"),
              meta: {
                phone: "value" as const,
                align: "right" as const,
                label: t("forms.columns.amount"),
                exportValue: (row: PrintableRecord) => row.amount?.minor ?? null,
              },
              cell: ({ row }: { row: { original: PrintableRecord } }) => (
                <span className="whitespace-nowrap tabular-nums">{amountText(row.original)}</span>
              ),
            },
          ]
        : []),
      {
        id: "print",
        header: t("common.print"),
        meta: { phone: "status", align: "right", label: t("common.print"), exportValue: false },
        cell: ({ row }) => <PrintButton of={row.original.name} build={row.original.print} />,
      },
    ];
  }, [t, locale, amounts]);

  if (query.isError) {
    return (
      <ErrorState message={t("forms.loadFailed")} retryLabel={t("forms.retry")} onRetry={() => void query.refetch()} />
    );
  }
  const icon = <Printer className="size-7" aria-hidden />;
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      primaryColumn={{ columnId: "document", opens: (row) => row.to !== undefined }}
      onRowClick={(row) => {
        if (row.to !== undefined) void navigate({ to: row.to });
      }}
      filters={[{ columnId: "search", type: "search", placeholder: t(`forms.items.${form}.search`) }]}
      filterValues={filterValues}
      onFilterChange={setFilterValues}
      exportAs={{ fileName: t("dataTable.fileNames.forms"), loadAll: async () => (await everyRow(query, rowsOf)).map(describe) }}
      loadMore={{
        hasNextPage: query.hasNextPage,
        isFetching: query.isFetchingNextPage,
        onLoadMore: () => void query.fetchNextPage(),
        pageSize: LIST_LIMIT_DEFAULT,
      }}
      emptyState={
        query.isPending ? (
          <LoadingState label={t("forms.loading")} />
        ) : searched ? (
          <EmptyState icon={icon} message={t("forms.noneFound")} />
        ) : (
          <BranchScopedEmptyState icon={icon} firstRun={{ message: t("forms.none") }} />
        )
      }
    />
  );
}
