import { useState } from "react";
import { Navigate, Outlet, useMatches, useNavigate, useSearch } from "@tanstack/react-router";
import { ClipboardCheck, FileUp, Package, PackagePlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { PAGE_TABS } from "@/modules/manifest.js";
import { canManageCompanySettings } from "@/settings/permissions.js";
import { DataTable } from "@/components/data-table";
import { FilterChips } from "@/components/filter-chips";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { usePartColumns } from "@/stock/columns.js";
import { CreatePartForm, type PartChoice } from "@/stock/PartForms.js";
import { PartPicker } from "@/stock/PartPicker.js";
import { CountsList } from "@/stock/Counts.js";
import { CountStockForm } from "@/stock/CountStockForm.js";
import { MovementsTab, type MovementFilter } from "@/stock/Movements.js";
import {
  canCountStock,
  canCreateParts,
  canReadCounts,
  canReadPurchaseOrders,
  canReadTransfers,
  canReceiveStock,
  canSeeStockValue,
} from "@/stock/permissions.js";
import { ItemPanel } from "@/stock/ItemPanel.js";
import { ReceivePartsForm } from "@/stock/ReceivePartsForm.js";
import { StockOverview } from "@/stock/StockOverview.js";
import { stockLevelsParams, useStockLevels, type PartsShown } from "@/stock/useStockOverview.js";
import { formatMoney } from "@/lib/format.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { OpenWork } from "@/stock/OpenWork.js";
import { PageStartProvider } from "@/stock/page-start.js";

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
  const canReceive = canReceiveStock(me?.role);
  // role-config: the Overview is the store's value, which the Technicien does not read (Proposed 2).
  const seesValue = canSeeStockValue(me?.role);
  // role-config: the Administrateur and the Technicien count; Direction reads counts to decide them.
  const canCount = canCountStock(me?.role);
  const showCounts = canReadCounts(me?.role);
  const showOrders = canReadPurchaseOrders(me?.role, me?.enabledModules);
  const [starting, setStarting] = useState<"receive" | "count" | undefined>(undefined);
  const [startSlot, setStartSlot] = useState<HTMLElement | null>(null);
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
      tabsLabel={t("stock.page.tabs.label")}
      tabs={tabs}
      active={tab}
      action={
        // One start per tab; the two order tabs put their own here.
        tab === "orders" || tab === "transfers"
          ? <div ref={setStartSlot} className="contents" />
          : tab === "counts"
          ? canCount && (
              <Button type="button" onClick={() => setStarting("count")}>
                <ClipboardCheck className="size-4" aria-hidden />
                {label("count-stock")}
              </Button>
            )
          : canReceive && (
              <Button type="button" onClick={() => setStarting("receive")}>
                <PackagePlus className="size-4" aria-hidden />
                {label("receive-stock")}
              </Button>
            )
      }
    >
      {tab === "overview" && <StockOverview />}
      {tab === "parts" && <PartsTab />}
      {tab === "movements" && <StockMovements />}
      {tab === "counts" && <CountsTab />}
      {(tab === "orders" || tab === "transfers") && (
        <PageStartProvider value={startSlot}>
          <Outlet />
        </PageStartProvider>
      )}
      {starting === "receive" && <ReceivePartsForm onDismiss={() => setStarting(undefined)} />}
      {starting === "count" && <CountStockForm onDismiss={() => setStarting(undefined)} />}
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

/** Stock › Items: find or add an item, and the list with what each one holds. An item opens in the side panel. */
function PartsTab() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const canCreate = canCreateParts(me?.role);
  const canImport = me !== undefined && canManageCompanySettings(me.role);
  const search = useSearch({ from: "/app/stock/parts" });
  const shown: PartsShown = search.show ?? "active";
  const [picked, setPicked] = useState<PartChoice | null>(null);
  const [creating, setCreating] = useState(false);

  const itemsQuery = useStockLevels(stockLevelsParams(shown));
  // Asked once per store: an empty answer means there is nothing under the chip.
  const belowZero = useStockLevels(stockLevelsParams("negative")).data?.pages[0];
  const items = itemsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const firstPage = itemsQuery.data?.pages[0];
  const total = firstPage?.total ?? null;
  const columns = usePartColumns(firstPage?.valueShown ?? false, "record", items);
  // An empty filter is not an empty catalogue: say which one it is.
  const emptyText =
    shown === "low"
      ? t(firstPage?.minimumsChecked === true ? "stock.parts.emptyLow" : "stock.parts.minimumsNotChecked")
      : shown === "negative"
        ? t("stock.parts.emptyNegative")
        : t("stock.parts.empty");
  const catalogueEmpty = shown === "active" || shown === "all";

  return (
    <>
      {/* The Technicien has no Overview, and dispatches, receives and confirms: their work is here. */}
      {me !== undefined && !canSeeStockValue(me.role) && (
        <div className="mb-6 empty:hidden">
          <OpenWork onlyMine />
        </div>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="sm:w-80">
          <PartPicker
            label={t(canCreate ? "stock.parts.findOrAdd" : "stock.parts.find")}
            value={null}
            onChange={setPicked}
            canCreate={canCreate}
          />
        </div>
        <FilterChips
          label={t("stock.parts.filters.show")}
          value={shown}
          onChange={(next: PartsShown) =>
            void navigate({ to: "/stock/parts", replace: true, search: next === "active" ? {} : { show: next } })
          }
          options={[
            { key: "active", label: t("stock.parts.filters.active") },
            ...(firstPage?.minimumsChecked === true || shown === "low"
              ? [{ key: "low" as const, label: t("stock.parts.filters.low") }]
              : []),
            ...((belowZero?.items.length ?? 0) > 0 || shown === "negative"
              ? [{ key: "negative" as const, label: t("stock.parts.filters.negative") }]
              : []),
            { key: "all", label: t("stock.parts.filters.all") },
          ]}
        />
      </div>

      <BranchScopeLine
        className="mt-4"
        count={itemsQuery.isPending ? undefined : items.length}
        hasMore={itemsQuery.hasNextPage}
      />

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
            onRowClick={(row) => setPicked({ id: row.id, name: row.name, unit: row.unit })}
            {...(canImport && {
              listActions: [
                {
                  key: "import",
                  label: t("imports.action"),
                  icon: FileUp,
                  onSelect: () => void navigate({ to: "/more/import", search: { kind: "STOCK" } }),
                },
              ],
            })}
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
                  firstRun={{
                    message: emptyText,
                    ...(catalogueEmpty && canCreate
                      ? { action: { label: label("create-inventory-item"), onClick: () => setCreating(true) } }
                      : {}),
                  }}
                />
              )
            }
          />
        </div>
      )}

      {picked !== null && (
        <ItemPanel
          key={picked.id}
          part={picked}
          level={items.find((item) => item.id === picked.id)}
          onClose={() => setPicked(null)}
        />
      )}
      {creating && <CreatePartForm onCreated={setPicked} onDismiss={() => setCreating(false)} />}
    </>
  );
}

type CountsShown = "SUBMITTED" | "APPROVED" | "REJECTED";

/** Stock › Counts (#759): "Counts waiting" by default, then the approved and the rejected ones. */
function CountsTab() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { status, decide } = useSearch({ from: "/app/stock/counts" });
  const shown: CountsShown = status ?? "SUBMITTED";
  const show = (next: CountsShown) =>
    void navigate({ to: "/stock/counts", replace: true, search: next === "SUBMITTED" ? {} : { status: next } });
  const [openItem, setOpenItem] = useState<PartChoice | undefined>(undefined);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <FilterChips
          layout="wrap"
          label={t("stock.counts.filters.show")}
          value={shown}
          onChange={show}
          options={[
            { key: "SUBMITTED", label: t("stock.counts.filters.waiting") },
            { key: "APPROVED", label: t("stock.counts.filters.approved") },
            { key: "REJECTED", label: t("stock.counts.filters.rejected") },
          ]}
        />
      </div>
      <div className="mt-4">
        <CountsList shown={shown} onOpenItem={setOpenItem} decide={decide} onDecided={() => show(shown)} />
      </div>
      {openItem !== undefined && <ItemPanel key={openItem.id} part={openItem} onClose={() => setOpenItem(undefined)} />}
    </>
  );
}
