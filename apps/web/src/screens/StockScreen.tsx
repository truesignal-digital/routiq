import { useState } from "react";
import { Navigate, Outlet, useMatches, useNavigate, useSearch } from "@tanstack/react-router";
import { Archive, ClipboardCheck, Package, PackagePlus, Pencil, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InventoryItem, StockLevel } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { PAGE_TABS } from "@/modules/manifest.js";
import { DataTable, type DataTableRowAction } from "@/components/data-table";
import { FilterChips } from "@/components/filter-chips";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { usePartColumns } from "@/stock/columns.js";
import { CreatePartForm, EditPartForm, type PartChoice } from "@/stock/PartForms.js";
import { PartPicker } from "@/stock/PartPicker.js";
import { CountsList, PartCounts } from "@/stock/Counts.js";
import { CountStockForm } from "@/stock/CountStockForm.js";
import { MovementsTab, type MovementFilter } from "@/stock/Movements.js";
import {
  canCountStock,
  canCreateParts,
  canEditParts,
  canReadCounts,
  canReadPurchaseOrders,
  canReadTransfers,
  canReceiveStock,
  canRecordOpeningStock,
  canSeeStockValue,
} from "@/stock/permissions.js";
import { OpeningStockForm } from "@/stock/OpeningStockForm.js";
import { ReceivePartsForm } from "@/stock/ReceivePartsForm.js";
import { PartIssues } from "@/stock/Issues.js";
import { PartReceipts } from "@/stock/Receipts.js";
import { StockOverview } from "@/stock/StockOverview.js";
import { useInventoryItem } from "@/stock/useInventoryItems.js";
import { stockLevelsParams, useStockLevels, type PartsShown } from "@/stock/useStockOverview.js";
import { formatMoney } from "@/lib/format.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { OpenWork } from "@/stock/OpenWork.js";

type StockTab = "overview" | "parts" | "movements" | "counts" | "orders" | "transfers";

const STOCK_TAB_PATH: Record<StockTab, string> = {
  overview: "/stock",
  parts: "/stock/parts",
  movements: "/stock/movements",
  counts: "/stock/counts",
  orders: PAGE_TABS["stock.orders"].to,
  transfers: "/stock/transfers",
};

export function stockTabOf(routeId: string | undefined): StockTab {
  if (routeId === "/app/stock/parts") return "parts";
  if (routeId === "/app/stock/movements") return "movements";
  if (routeId === "/app/stock/counts") return "counts";
  if (routeId === "/app/stock/orders") return "orders";
  if (routeId === "/app/stock/transfers") return "transfers";
  return "overview";
}

/**
 * The Stock page (docs/specs/stock.md): Overview (what waits, what is on hand,
 * what changed and the store's value, #760),
 * Parts (find, create and list parts with what each holds, #753), Movements
 * (every movement of the store), Counts (the counts waiting for a decision,
 * and the decided ones, #759), Purchase orders, the Purchasing module's tab, and
 * Transfer orders between two branches. The shell opens it only while Stock is on (`ModulePageGate`).
 */
export function StockScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const canCreate = canCreateParts(me?.role);
  const canReceive = canReceiveStock(me?.role);
  // role-config: parts on the shelf at go-live are Direction's and the Administrateur's (owner, 2026-12-15).
  const canOpen = canRecordOpeningStock(me?.role);
  // role-config: the Overview is the store's value, which the Technicien does not read (Proposed 2).
  const seesValue = canSeeStockValue(me?.role);
  // role-config: the Administrateur and the Technicien count; Direction reads counts to decide them.
  const canCount = canCountStock(me?.role);
  const showCounts = canReadCounts(me?.role);
  const showOrders = canReadPurchaseOrders(me?.role, me?.enabledModules);
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [opening, setOpening] = useState(false);
  const [counting, setCounting] = useState(false);
  const tab = stockTabOf(useMatches({ select: (matches) => matches.at(-1)?.routeId }));

  if (tab === "overview" && me !== undefined && !seesValue) return <Navigate to="/stock/parts" replace />;
  if (tab === "counts" && me !== undefined && !showCounts) return <Navigate to="/stock/parts" replace />;

  const keys: StockTab[] = [
    ...(seesValue ? (["overview"] as const) : []),
    "parts",
    "movements",
    ...(showCounts ? (["counts"] as const) : []),
    ...(showOrders ? (["orders"] as const) : []),
    ...(canReadTransfers(me?.role) && me?.oneBranch !== true ? (["transfers"] as const) : []),
  ];
  const tabs: ModulePageTab<StockTab>[] = keys.map((key) => ({
    key,
    label: t(`stock.page.tabs.${key}`),
    to: STOCK_TAB_PATH[key],
  }));

  return (
    <ModulePage
      title={t("stock.title")}
      description={t("stock.subtitle")}
      tabsLabel={t("stock.page.tabs.label")}
      tabs={tabs}
      active={tab}
      action={
        // The two order tabs carry their own button.
        tab !== "orders" && tab !== "transfers" && (canCreate || canReceive || canOpen || canCount) && (
          <div className="flex flex-wrap gap-2">
            {canCreate && (
              <Button type="button" variant={canReceive || canCount ? "outline" : "default"} onClick={() => setCreating(true)}>
                <Plus className="size-4" aria-hidden />
                {label("create-inventory-item")}
              </Button>
            )}
            {canReceive && (
              <Button type="button" variant={tab === "counts" ? "outline" : "default"} onClick={() => setReceiving(true)}>
                <PackagePlus className="size-4" aria-hidden />
                {label("receive-stock")}
              </Button>
            )}
            {canOpen && (
              <Button type="button" variant="outline" onClick={() => setOpening(true)}>
                <Archive className="size-4" aria-hidden />
                {label("record-opening-stock")}
              </Button>
            )}
            {canCount && (
              <Button
                type="button"
                variant={tab === "counts" || !canReceive ? "default" : "outline"}
                onClick={() => setCounting(true)}
              >
                <ClipboardCheck className="size-4" aria-hidden />
                {label("count-stock")}
              </Button>
            )}
          </div>
        )
      }
    >
      {tab === "overview" && <StockOverview />}
      {tab === "parts" && <PartsTab />}
      {tab === "movements" && <StockMovements />}
      {tab === "counts" && <CountsTab />}
      {(tab === "orders" || tab === "transfers") && <Outlet />}
      {creating && <CreatePartForm onDismiss={() => setCreating(false)} />}
      {receiving && <ReceivePartsForm onDismiss={() => setReceiving(false)} />}
      {opening && <OpeningStockForm onDismiss={() => setOpening(false)} />}
      {counting && <CountStockForm onDismiss={() => setCounting(false)} />}
    </ModulePage>
  );
}

/** Stock › Movements, its kind filter in the address. */
function StockMovements() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/stock/movements" });
  const kind: MovementFilter = search.kind ?? "ALL";
  return (
    <MovementsTab
      kind={kind}
      onKindChange={(next) =>
        void navigate({ to: "/stock/movements", replace: true, search: next === "ALL" ? {} : { kind: next } })
      }
    />
  );
}

/** Stock › Parts: the part picker, the part it found, and the list with what each part holds. */
function PartsTab() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const canCreate = canCreateParts(me?.role);
  const canEdit = canEditParts(me?.role);
  const canReceive = canReceiveStock(me?.role);
  const canCount = canCountStock(me?.role);
  const [receivingPicked, setReceivingPicked] = useState(false);
  const [countingPicked, setCountingPicked] = useState(false);
  const search = useSearch({ from: "/app/stock/parts" });
  const shown: PartsShown = search.show ?? "active";
  const [picked, setPicked] = useState<PartChoice | null>(null);
  const [editing, setEditing] = useState<InventoryItem | undefined>(undefined);

  const itemsQuery = useStockLevels(stockLevelsParams(shown));
  const items = itemsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const firstPage = itemsQuery.data?.pages[0];
  const total = firstPage?.total ?? null;
  const columns = usePartColumns(firstPage?.valueShown ?? false);
  const pickedItem = useInventoryItem(picked?.id);
  // An empty filter is not an empty catalogue: say which one it is.
  const emptyText =
    shown === "low"
      ? t(firstPage?.minimumsChecked === true ? "stock.parts.emptyLow" : "stock.parts.minimumsNotChecked")
      : shown === "negative"
        ? t("stock.parts.emptyNegative")
        : t("stock.parts.empty");

  const rowActions = (item: StockLevel): DataTableRowAction<StockLevel>[] =>
    canEdit
      ? [{ key: "edit", label: label("update-inventory-item"), icon: Pencil, onSelect: () => setEditing(item) }]
      : [];

  return (
    <>
      {/* The Technicien has no Overview, and dispatches, receives and confirms: their work is here. */}
      {me !== undefined && !canSeeStockValue(me.role) && (
        <div className="mb-6">
          <OpenWork onlyMine />
        </div>
      )}
      <section className="flex flex-col gap-3 rounded-lg border p-4">
        <PartPicker label={t("stock.parts.find")} value={picked} onChange={setPicked} canCreate={canCreate} />
        {picked !== null && (
          <div data-slot="picked-part" className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              <span className="text-muted-foreground">{t("stock.parts.selected")}</span>{" "}
              <span className="font-medium">{picked.name}</span>
              <span className="text-muted-foreground"> · {t(`stock.units.${picked.unit}`)}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {canEdit && pickedItem.data !== undefined && (
                <Button type="button" variant="outline" onClick={() => setEditing(pickedItem.data)}>
                  <Pencil className="size-4" aria-hidden />
                  {label("update-inventory-item")}
                </Button>
              )}
              {canReceive && (
                <Button type="button" variant="outline" onClick={() => setReceivingPicked(true)}>
                  <PackagePlus className="size-4" aria-hidden />
                  {label("receive-stock")}
                </Button>
              )}
              {canCount && (
                <Button type="button" variant="outline" onClick={() => setCountingPicked(true)}>
                  <ClipboardCheck className="size-4" aria-hidden />
                  {label("count-stock")}
                </Button>
              )}
            </div>
          </div>
        )}
        {picked !== null && <PartReceipts key={picked.id} itemId={picked.id} partName={picked.name} />}
        {picked !== null && <PartIssues key={`issues-${picked.id}`} item={picked} />}
        {picked !== null && <PartCounts key={`counts-${picked.id}`} item={picked} />}
      </section>
      {picked !== null && receivingPicked && (
        <ReceivePartsForm key={picked.id} part={picked} onDismiss={() => setReceivingPicked(false)} />
      )}
      {picked !== null && countingPicked && (
        <CountStockForm key={`count-${picked.id}`} part={picked} onDismiss={() => setCountingPicked(false)} />
      )}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <FilterChips
          layout="wrap"
          label={t("stock.parts.filters.show")}
          value={shown}
          onChange={(next: PartsShown) =>
            void navigate({ to: "/stock/parts", replace: true, search: next === "active" ? {} : { show: next } })
          }
          options={[
            { key: "active", label: t("stock.parts.filters.active") },
            { key: "all", label: t("stock.parts.filters.all") },
            ...(firstPage?.minimumsChecked === true || shown === "low"
              ? [{ key: "low" as const, label: t("stock.parts.filters.low") }]
              : []),
            { key: "negative", label: t("stock.parts.filters.negative") },
          ]}
        />
      </div>

      <BranchScopeLine
        className="mt-4"
        count={itemsQuery.isPending ? undefined : items.length}
        hasMore={itemsQuery.hasNextPage}
      />

      {total !== null && (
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

      {itemsQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("stock.parts.loadFailed")}
          retryLabel={t("stock.parts.retry")}
          onRetry={() => void itemsQuery.refetch()}
        />
      ) : (
        <div className="mt-4">
          <DataTable
            columns={columns}
            data={items}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "name" }}
            // The part opens above the list with its Receipts history (#757).
            onRowClick={(row) => {
              setPicked({ id: row.id, name: row.name, unit: row.unit });
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            rowActions={rowActions}
            loadMore={{
              hasNextPage: itemsQuery.hasNextPage ?? false,
              isFetching: itemsQuery.isFetchingNextPage,
              onLoadMore: () => void itemsQuery.fetchNextPage(),
            }}
            emptyState={
              itemsQuery.isPending ? (
                <LoadingState label={t("stock.parts.loading")} />
              ) : (
                <BranchScopedEmptyState
                  icon={<Package className="size-7" aria-hidden />}
                  message={emptyText}
                  firstRun={{ message: emptyText }}
                />
              )
            }
          />
        </div>
      )}

      {editing !== undefined && (
        <EditPartForm
          key={editing.id}
          item={editing}
          onDone={() => {
            if (picked?.id === editing.id) setPicked(null);
          }}
          onDismiss={() => setEditing(undefined)}
        />
      )}
    </>
  );
}

type CountsShown = "SUBMITTED" | "APPROVED" | "REJECTED";

/** Stock › Counts (#759): "Counts waiting" by default, then the approved and the rejected ones. */
function CountsTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const status = useSearch({ from: "/app/stock/counts", select: (search) => search.status });
  const shown: CountsShown = status ?? "SUBMITTED";
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <FilterChips
          layout="wrap"
          label={t("stock.counts.filters.show")}
          value={shown}
          onChange={(next: CountsShown) =>
            void navigate({ to: "/stock/counts", replace: true, search: next === "SUBMITTED" ? {} : { status: next } })
          }
          options={[
            { key: "SUBMITTED", label: t("stock.counts.filters.waiting") },
            { key: "APPROVED", label: t("stock.counts.filters.approved") },
            { key: "REJECTED", label: t("stock.counts.filters.rejected") },
          ]}
        />
      </div>
      <div className="mt-4">
        <CountsList shown={shown} />
      </div>
    </>
  );
}
