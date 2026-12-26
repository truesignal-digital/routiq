import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FileUp, Package, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableFilter, type DataTableListAction } from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { everyPage } from "@/components/table-export";
import { formatMoney } from "@/lib/format.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import { canManageCompanySettings } from "@/settings/permissions.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { usePartColumns } from "./columns.js";
import { ItemPanel } from "./ItemPanel.js";
import { OpenWork } from "./OpenWork.js";
import { CreatePartForm, type PartChoice } from "./PartForms.js";
import { canCreateParts, canSeeStockValue } from "./permissions.js";
import { stockLevelsParams, useStockLevels, type PartsShown } from "./useStockOverview.js";

const FILTER_KEYS = ["q", "show"] as const;
const SHOWN = ["active", "low", "negative", "all"] as const satisfies readonly PartsShown[];

/** Stock › Items: the list with what each one holds. An item opens in the side panel. */
export function PartsTab() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const canCreate = canCreateParts(me?.role);
  const [filterValues, setFilterValues] = useUrlFilters(FILTER_KEYS);
  const shown = (filterValues.show ?? "active") as PartsShown;
  const typed = filterValues.q ?? "";
  const [picked, setPicked] = useState<PartChoice | null>(null);
  /** The name the create form starts from; undefined while it is closed. */
  const [creating, setCreating] = useState<string | undefined>(undefined);

  const listActions: DataTableListAction[] = [
    ...(canCreate
      ? [{ key: "create", label: label("create-inventory-item"), icon: Plus, onSelect: () => setCreating("") }]
      : []),
    ...(me !== undefined && canManageCompanySettings(me.role)
      ? [
          {
            key: "import",
            label: t("imports.action"),
            icon: FileUp,
            onSelect: () => void navigate({ to: "/more/import", search: { kind: "STOCK" } }),
          },
        ]
      : []),
  ];

  const itemsQuery = useStockLevels(stockLevelsParams(shown, typed));
  const items = itemsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const firstPage = itemsQuery.data?.pages[0];
  const total = firstPage?.total ?? null;
  const columns = usePartColumns(firstPage?.valueShown ?? false, "record", itemsQuery.hasNextPage ? undefined : items);
  const filters = useMemo<DataTableFilter[]>(
    () => [
      { columnId: "q", type: "search", placeholder: t("stock.parts.searchPlaceholder") },
      {
        columnId: "show",
        type: "select",
        placeholder: t("stock.parts.columns.status"),
        defaultValue: "active",
        options: SHOWN.map((value) => ({ value, label: t(`stock.parts.filters.${value}`) })),
      },
    ],
    [t],
  );
  // An empty filter is not an empty catalogue: say which one it is.
  const emptyText =
    shown === "low"
      ? t(firstPage?.minimumsChecked === true ? "stock.parts.emptyLow" : "stock.parts.minimumsNotChecked")
      : shown === "negative"
        ? t("stock.parts.emptyNegative")
        : t("stock.parts.empty");
  const catalogueEmpty = shown === "active" || shown === "all";
  const createAction = (name: string) =>
    canCreate ? { action: { label: label("create-inventory-item"), onClick: () => setCreating(name) } } : {};

  return (
    <>
      {/* The Technicien has no Overview, and dispatches, receives and confirms: one line opens their work, above the items they came for. */}
      {me !== undefined && !canSeeStockValue(me.role) && (
        <div className="mb-4">
          <OpenWork onlyMine />
        </div>
      )}
      <BranchScopeLine
        className="mb-4"
        count={itemsQuery.isPending ? undefined : items.length}
        hasMore={itemsQuery.hasNextPage}
      />

      {itemsQuery.isError ? (
        <ErrorState
          message={t("stock.parts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void itemsQuery.refetch()}
        />
      ) : (
        <DataTable
          columns={columns}
          data={items}
          getRowId={(row) => row.id}
          primaryColumn={{ columnId: "name" }}
          onRowClick={(row) => setPicked({ id: row.id, name: row.name, unit: row.unit })}
          filters={filters}
          filterValues={filterValues}
          onFilterChange={setFilterValues}
          exportAs={{ fileName: t("dataTable.fileNames.parts"), loadAll: () => everyPage(itemsQuery) }}
          {...(listActions.length > 0 && { listActions })}
          loadMore={{
            hasNextPage: itemsQuery.hasNextPage ?? false,
            isFetching: itemsQuery.isFetchingNextPage,
            onLoadMore: () => void itemsQuery.fetchNextPage(),
          }}
          emptyState={
            itemsQuery.isPending ? (
              <LoadingState label={t("stock.parts.loading")} />
            ) : typed !== "" ? (
              <EmptyState
                icon={<Package className="size-7" aria-hidden />}
                message={t("stock.parts.noMatch", { name: typed })}
                {...createAction(typed)}
              />
            ) : (
              <BranchScopedEmptyState
                icon={<Package className="size-7" aria-hidden />}
                message={emptyText}
                firstRun={{ message: emptyText, ...(catalogueEmpty ? createAction("") : {}) }}
              />
            )
          }
        />
      )}

      {total !== null && items.length > 0 && (
        // The total of every part the filter matches: the sum of the rows'
        // exact values, to the franc, once every page is loaded (#760).
        <p data-slot="stock-levels-total" className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-lg bg-muted/50 px-4 py-3 text-sm">
          <span className="font-medium">
            {t("stock.levels.total", { value: formatMoney(total.valueMinor, { currency: total.currency }) })}
          </span>
          {total.includesFlagged && (
            <span data-slot="stock-levels-total-flagged" className="text-warning-foreground">
              {t("stock.levels.totalIncludesFlagged", { count: total.flaggedParts })}
            </span>
          )}
        </p>
      )}

      {picked !== null && (
        <ItemPanel
          key={picked.id}
          part={picked}
          level={items.find((item) => item.id === picked.id)}
          onClose={() => setPicked(null)}
        />
      )}
      {creating !== undefined && (
        <CreatePartForm initialName={creating} onCreated={setPicked} onDismiss={() => setCreating(undefined)} />
      )}
    </>
  );
}
