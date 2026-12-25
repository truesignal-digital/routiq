import { useMemo } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowUpRight, Banknote, HandCoins, ReceiptText, Undo2, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { OWED_KINDS, type OwedItem, type OwedKind, type OwedResponse } from "@routiq/contracts";
import { DataTable, type DataTableColumn, type DataTableFilter } from "@/components/data-table";
import { MetricStrip, metricTiles, moneyMetric } from "@/components/metric-strip.js";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";
import { everyPage, exportDay } from "@/components/table-export";
import { EntrySummary } from "@/finance/EntrySummary.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { useRecordNumber } from "@/lib/record-number.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import { ALL_BRANCHES } from "@/shell/branch-context.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { aboutText, PaymentDialog } from "./PaymentForm.js";
import { useOwed } from "./useOwed.js";
import { owedSentence, partyName, payAction } from "./words.js";

const KIND_LOOK = {
  GIVE: { tone: "warning", icon: HandCoins },
  TAKE_BACK: { tone: "info", icon: Undo2 },
  PAY: { tone: "neutral", icon: ArrowUpRight },
} as const satisfies Record<OwedKind, { tone: StatusBadgeTone; icon: LucideIcon }>;

function useOwedColumns(): DataTableColumn<OwedItem>[] {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const recordNumber = useRecordNumber();
  return useMemo<DataTableColumn<OwedItem>[]>(() => {
    const column = (id: string, meta: DataTableColumn<OwedItem>["meta"]) => {
      const header = t(`finance.owed.columns.${id}`);
      return { id, header, meta: { ...meta, label: header } };
    };
    const who = (row: OwedItem) => partyName(row.party) ?? t("finance.owed.notNamed");
    const amount = (id: string, minor: (row: OwedItem) => number, phone: "value" | "hidden") => ({
      ...column(id, { phone, align: "right", exportValue: minor }),
      cell: ({ row }: { row: { original: OwedItem } }) => (
        <span className="tabular-nums whitespace-nowrap">
          {formatMoney(minor(row.original), { currency: row.original.currency, locale })}
        </span>
      ),
    });
    return [
      {
        ...column("party", { phone: "title", exportValue: who }),
        cell: ({ row }) => <span className="font-medium">{who(row.original)}</span>,
      },
      {
        ...column("kind", { phone: "status", exportValue: (row) => t(`finance.owed.kinds.${row.owed.kind}`) }),
        cell: ({ row }) => {
          const { tone, icon } = KIND_LOOK[row.original.owed.kind];
          return (
            <StatusBadge tone={tone} icon={icon}>
              {/* The person or garage is named beside it, and a phone has no room for more. */}
              {t(`finance.owed.badges.${row.original.owed.kind}`)}
            </StatusBadge>
          );
        },
      },
      {
        ...column("about", {
          phone: "meta",
          exportValue: [
            { label: t("finance.owed.columns.vehicle"), value: (row) => row.asset?.assetCode ?? null },
            {
              label: t("finance.owed.columns.workOrder"),
              value: (row) => (row.workOrder?.number == null ? null : recordNumber("work_order", row.workOrder.number)),
            },
            { label: t("finance.owed.columns.about"), value: (row) => row.workOrder?.description ?? null },
          ],
        }),
        cell: ({ row }) => aboutText(row.original),
      },
      {
        ...column("since", { phone: "meta", exportValue: (row) => exportDay(row.since) }),
        cell: ({ row }) => formatDate(row.original.since, locale, "short"),
      },
      amount("cost", (row) => row.settledCostMinor, "hidden"),
      amount("paid", (row) => row.paidOutMinor, "hidden"),
      amount("left", (row) => row.owed.amountMinor, "value"),
    ];
  }, [t, locale, recordNumber]);
}

const FILTER_KEYS = ["q", "kind"] as const;

/**
 * Money › To settle (#891): what the cash desk owes its people, what they owe
 * it, and the garages still to pay, oldest first. A payment opened from a To do
 * row arrives as `?pay=<settlement>`.
 */
export function OwedList() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { pay, branch } = useSearch({ strict: false }) as { pay?: string; branch?: string };
  const [filterValues, setFilterValues] = useUrlFilters(FILTER_KEYS);
  const kind = filterValues.kind as OwedKind | undefined;
  const q = filterValues.q;
  // A summed To do row counts every branch, so its link lists every branch.
  const everywhere = branch === "all";
  const scope = everywhere ? { branchId: ALL_BRANCHES } : {};
  const list = useOwed({ ...scope, kind, q });
  // The tiles pick the kind, so they keep the other kinds' sums.
  const totals = useOwed({ ...scope, q }).data?.pages[0]?.totals ?? [];
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = useOwedColumns();
  const filtered = kind !== undefined || q !== undefined;
  const openPayment = (settlementId: string | undefined) =>
    void navigate({
      to: ".",
      replace: settlementId === undefined,
      resetScroll: false,
      search: (previous: Record<string, unknown>) => ({ ...previous, pay: settlementId }),
    } as never);

  const openExpense = (row: OwedItem) =>
    void navigate({ to: "/finance/entries/$entryId", params: { entryId: row.entryId } });
  const amountLeft = (row: OwedItem) => formatMoney(row.owed.amountMinor, { currency: row.currency, locale: i18n.language });

  const filters: DataTableFilter[] = [
    { columnId: "q", type: "search", placeholder: t("finance.owed.search") },
    {
      columnId: "kind",
      type: "select",
      placeholder: t("finance.owed.kind"),
      options: OWED_KINDS.map((value) => ({ value, label: t(`finance.owed.kinds.${value}`) })),
    },
  ];
  const tiles = metricTiles(
    totals.map((total: OwedResponse["totals"][number]) => ({
      id: `owed-${total.kind}`,
      label: t(`finance.owed.kinds.${total.kind}`),
      ...moneyMetric(total.amountMinor, total.currency),
      hint: t("finance.owed.counted", { count: total.count }),
      selected: kind === total.kind,
      onSelect: () => setFilterValues({ ...filterValues, kind: kind === total.kind ? "" : total.kind }),
    })),
  );

  return (
    <div className="flex flex-col gap-4">
      {tiles !== undefined && <MetricStrip tiles={tiles} />}
      {!everywhere && <BranchScopeLine count={list.isPending ? undefined : rows.length} hasMore={list.hasNextPage} />}
      {list.isError ? (
        <ErrorState
          message={t("finance.owed.loadFailed")}
          retryLabel={t("finance.entries.retry")}
          onRetry={() => void list.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.settlementId}
          primaryColumn={{ columnId: "party" }}
          rowViewer={{
            title: (row) =>
              row.canPay
                ? owedSentence(t, row.owed.kind, row.party, amountLeft(row))
                : (partyName(row.party) ?? t("finance.owed.notNamed")),
            description: aboutText,
            render: (row) => <EntrySummary entryId={row.entryId} payElsewhere={row.canPay} />,
            fullScreen: { label: t("finance.entries.viewer.fullScreen"), onOpen: openExpense },
            actions: (row, panel) =>
              row.canPay ? (
                <Button
                  type="button"
                  className="min-h-11"
                  onClick={() => {
                    panel.close();
                    openPayment(row.settlementId);
                  }}
                >
                  <Banknote aria-hidden />
                  {payAction(t, row.owed.kind, amountLeft(row))}
                </Button>
              ) : null,
          }}
          rowActions={(row) => [
            ...(row.canPay
              ? [
                  {
                    key: "pay",
                    label: owedSentence(t, row.owed.kind, row.party, amountLeft(row)),
                    icon: Banknote,
                    onSelect: () => openPayment(row.settlementId),
                  },
                ]
              : []),
            {
              key: "expense",
              label: t("finance.owed.openExpense"),
              icon: ReceiptText,
              onSelect: () => openExpense(row),
            },
          ]}
          {...((rows.length > 0 || filtered) && {
            filters,
            filterValues,
            onFilterChange: setFilterValues,
          })}
          exportAs={{ fileName: t("dataTable.fileNames.owed"), loadAll: () => everyPage(list) }}
          loadMore={{
            hasNextPage: list.hasNextPage,
            isFetching: list.isFetchingNextPage,
            onLoadMore: () => void list.fetchNextPage(),
          }}
          emptyState={
            list.isPending ? (
              <LoadingState label={t("finance.owed.loading")} />
            ) : (
              <BranchScopedEmptyState
                icon={<Banknote className="size-7" aria-hidden />}
                firstRun={{ message: t(filtered ? "finance.owed.emptyFiltered" : "finance.owed.empty") }}
              />
            )
          }
        />
      )}
      {pay !== undefined && (
        <PaymentDialog key={pay} settlementId={pay} onDismiss={() => openPayment(undefined)} />
      )}
    </div>
  );
}
