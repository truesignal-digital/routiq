import { useMemo } from "react";
import type { SortingState } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import { FileText, Receipt } from "lucide-react";
import { LIST_LIMIT_DEFAULT, type FinancialEntryListItem } from "@routiq/contracts";
import { DataTable, type DataTableColumn, type DataTableProps } from "@/components/data-table.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { RecordText } from "@/components/record-number";
import { EntryEventStatus, foldedAmountClass, isFolded } from "@/finance/EntryCancellation.js";
import { useFinanceEntryColumns, type FinanceEntryColumnId } from "@/finance/entryColumns.js";
import { useExportEntries } from "@/finance/useExportEntries.js";
import { formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { cn } from "@/lib/utils";
import { contributes } from "@/modules/manifest.js";
import { useVehicle } from "../context.js";
import { entrySteps } from "../flow.js";
import { LinkButton, useStepLabel } from "../parts.js";
import { EvidenceMark } from "../panel/shared.js";
import { DESTRUCTIVE_STEPS, STEP_ICONS } from "../steps.js";
import type { useVehicleEntries, VehicleEntriesFilter } from "../useVehicle.js";

/** The Money list's own columns; the truck is the page, so its column is not here. */
const COLUMNS: readonly FinanceEntryColumnId[] = [
  "category",
  "status",
  "economicDate",
  "amount",
  "counterpartyName",
  "linkedTo",
  "entryNumber",
];

export const DEFAULT_SORTING: SortingState = [{ id: "economicDate", desc: true }];

/**
 * This vehicle's entries, on the table every list uses. Three columns differ
 * from Money › Entries: the amount is the vehicle's share, the status says
 * when a receipt is missing, and the links open beside the page.
 */
export function MoneyEntries({
  filter,
  query,
  sorting,
  onSortingChange,
  ...filtering
}: Pick<DataTableProps<FinancialEntryListItem>, "filters" | "filterValues" | "onFilterChange"> & {
  filter: VehicleEntriesFilter;
  query: ReturnType<typeof useVehicleEntries>;
  sorting: SortingState;
  onSortingChange: (sorting: SortingState) => void;
}) {
  const { t, i18n } = useTranslation();
  const { asset, viewer, panel } = useVehicle();
  const locale = i18n.language;
  const stepLabel = useStepLabel();
  const { exportEntries, preparing } = useExportEntries({ assetId: asset.id, ...filter });
  const shared = useFinanceEntryColumns(COLUMNS);
  const tripLinks = contributes("fields", "entry.tripLink", viewer.enabledModules);
  const workOrderLinks = contributes("fields", "entry.workOrderLink", viewer.enabledModules);

  const columns = useMemo(() => {
    const money = (entry: FinancialEntryListItem, minor: number, context: "ledger" | "record") =>
      formatMoney(minor, {
        currency: entry.currency,
        locale,
        sign: context === "ledger" ? { context, direction: entry.direction } : { context },
      });
    // Parts from the store (#758) are an allocation, not a payment: the entry itself is 0.
    const storeText = ({ stockMovement: store }: FinancialEntryListItem) =>
      store === undefined
        ? undefined
        : t(store.kind === "RETURN" ? "vehicle.money.storePartsReturned" : "vehicle.money.storeParts", {
            part: store.itemName,
            quantity: store.quantity,
          });
    return shared.map((column): DataTableColumn<FinancialEntryListItem> => {
      const { cell } = column;
      const { phoneText } = column.meta;
      switch (column.id) {
        case "category":
          return {
            ...column,
            meta: { ...column.meta, phoneText: (entry) => storeText(entry) ?? phoneText?.(entry) },
            cell: (context) =>
              storeText(context.row.original) ?? (typeof cell === "function" ? cell(context) : null),
          };
        case "amount":
          return {
            ...column,
            // The read sorts by the whole entry, not by this vehicle's share.
            enableSorting: false,
            cell: ({ row: { original: entry } }) => {
              const share = entry.assetShareMinor ?? entry.amountMinor;
              return (
                <span className="flex flex-col items-end">
                  <span className={cn("font-semibold whitespace-nowrap tabular-nums", foldedAmountClass(entry))}>
                    {money(entry, share, "ledger")}
                  </span>
                  {isFolded(entry) && <span className="sr-only">{t("finance.entries.events.countsZero")}</span>}
                  {entry.stockMovement === undefined && share !== entry.amountMinor && (
                    <span className="text-xs font-normal text-muted-foreground">
                      {t("vehicle.money.ofEntry", { amount: money(entry, entry.amountMinor, "record") })}
                    </span>
                  )}
                </span>
              );
            },
          };
        case "linkedTo":
          return {
            ...column,
            cell: ({ row: { original: entry } }) => {
              const links = entry.assetLinks;
              const workOrderRef = recordNumberText(t, "work_order", links?.workOrderNumber ?? null);
              return (
                <span className="flex flex-col items-start whitespace-normal">
                  {tripLinks && links?.activityId != null && (
                    <LinkButton onClick={() => panel.openRecord({ kind: "trip", id: links.activityId ?? "" })}>
                      <RecordText
                        text={t("vehicle.money.forTrip", { number: links.activityNumber ?? "" })}
                        numbers={[links.activityNumber]}
                      />
                    </LinkButton>
                  )}
                  {workOrderLinks && links?.workOrderId != null && (
                    <LinkButton onClick={() => panel.openRecord({ kind: "work_order", id: links.workOrderId ?? "" })}>
                      <RecordText text={t("vehicle.money.forWorkOrder", { ref: workOrderRef })} numbers={[workOrderRef]} />
                    </LinkButton>
                  )}
                </span>
              );
            },
          };
        default:
          // `status` is an accessor column, so it carries no id of its own.
          return "accessorKey" in column && column.accessorKey === "status"
            ? {
                ...column,
                cell: ({ row: { original: entry } }) => (
                  <span className="flex flex-col items-start gap-1">
                    <EntryEventStatus entry={entry} />
                    {entry.stockMovement === undefined && <EvidenceMark entry={entry} quiet />}
                  </span>
                ),
              }
            : column;
      }
    });
  }, [shared, t, locale, panel, tripLinks, workOrderLinks]);

  return (
    <DataTable
      {...filtering}
      columns={columns}
      data={query.data?.pages.flatMap((page) => page.entries) ?? []}
      getRowId={(entry) => entry.id}
      enableColumnVisibility
      sorting={sorting}
      defaultSorting={DEFAULT_SORTING}
      onSortingChange={onSortingChange}
      primaryColumn={{ columnId: "category", opens: (entry) => entry.stockMovement === undefined }}
      onRowClick={(entry) => panel.openRecord({ kind: "entry", id: entry.id })}
      // A step that waits for somebody else is in the entry's own panel, with the reason.
      rowActions={(entry) =>
        entry.stockMovement !== undefined
          ? []
          : entrySteps(entry, viewer)
              .offered.filter(({ lock }) => lock === undefined)
              .map(({ step }) => ({
                key: step.key,
                label: stepLabel(step),
                icon: STEP_ICONS[step.key],
                destructive: DESTRUCTIVE_STEPS.has(step.key),
                onSelect: () => panel.openStep(step),
              }))
      }
      listActions={[
        {
          key: "export",
          label: t("finance.export.button"),
          icon: FileText,
          onSelect: exportEntries,
          busy: preparing ? t("finance.export.preparing") : undefined,
        },
      ]}
      exportAs="own-file"
      loadMore={{
        hasNextPage: query.hasNextPage,
        isFetching: query.isFetchingNextPage,
        onLoadMore: () => void query.fetchNextPage(),
        pageSize: LIST_LIMIT_DEFAULT,
      }}
      emptyState={
        // In the table, so a filter whose read failed can still be changed.
        query.isError ? (
          <ErrorState
            message={t("vehicle.money.loadFailed")}
            retryLabel={t("vehicle.panel.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : query.isPending ? (
          <LoadingState label={t("vehicle.money.loading")} />
        ) : (
          <EmptyState icon={<Receipt className="size-6" aria-hidden />} message={t("vehicle.money.noEntries")} />
        )
      }
    />
  );
}
