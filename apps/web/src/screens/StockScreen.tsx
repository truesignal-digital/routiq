import { useState } from "react";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { ClipboardCheck, Package, PackagePlus, Pencil, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InventoryItem } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { DataTable, type DataTableRowAction } from "@/components/data-table";
import { FilterChips } from "@/components/filter-chips";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { usePartColumns } from "@/stock/columns.js";
import { CreatePartForm, EditPartForm, type PartChoice } from "@/stock/PartForms.js";
import { PartPicker } from "@/stock/PartPicker.js";
import { CountsList, PartCounts } from "@/stock/Counts.js";
import { CountStockForm } from "@/stock/CountStockForm.js";
import {
  canCountStock,
  canCreateParts,
  canEditParts,
  canReadCounts,
  canReceiveStock,
} from "@/stock/permissions.js";
import { ReceivePartsForm } from "@/stock/ReceivePartsForm.js";
import { PartIssues } from "@/stock/Issues.js";
import { PartReceipts } from "@/stock/Receipts.js";
import { useInventoryItem, useInventoryItems } from "@/stock/useInventoryItems.js";

type StockTab = "parts" | "counts";
type PartsShown = "active" | "all";

/**
 * The Stock page (docs/specs/stock.md, #753). Its tabs will be Overview,
 * Parts, Movements and Counts. Parts: find a part as you type, create one
 * when it does not exist, and the list of every part. Counts (#759): the
 * counts waiting for a decision, and the decided ones. The shell opens it
 * only while Stock is on (`ModulePageGate`).
 */
export function StockScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const canCreate = canCreateParts(me?.role);
  const canReceive = canReceiveStock(me?.role);
  // role-config: the Administrateur and the Technicien count; Direction reads counts to decide them.
  const canCount = canCountStock(me?.role);
  const showCounts = canReadCounts(me?.role);
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [counting, setCounting] = useState(false);
  const pathname = useLocation({ select: (location) => location.pathname });
  const active: StockTab = showCounts && pathname.endsWith("/stock/counts") ? "counts" : "parts";

  const tabs: ModulePageTab<StockTab>[] = [
    { key: "parts", label: t("stock.page.tabs.parts"), to: "/stock/parts" },
    ...(showCounts ? [{ key: "counts" as const, label: t("stock.page.tabs.counts"), to: "/stock/counts" }] : []),
  ];

  return (
    <ModulePage
      title={t("stock.title")}
      description={t("stock.subtitle")}
      tabsLabel={t("stock.page.tabs.label")}
      tabs={tabs}
      active={active}
      action={
        (canCreate || canReceive || canCount) && (
          <div className="flex flex-wrap gap-2">
            {canCreate && (
              <Button type="button" variant={canReceive || canCount ? "outline" : "default"} onClick={() => setCreating(true)}>
                <Plus className="size-4" aria-hidden />
                {label("create-inventory-item")}
              </Button>
            )}
            {canReceive && (
              <Button type="button" variant={active === "counts" ? "outline" : "default"} onClick={() => setReceiving(true)}>
                <PackagePlus className="size-4" aria-hidden />
                {label("receive-stock")}
              </Button>
            )}
            {canCount && (
              <Button
                type="button"
                variant={active === "counts" || !canReceive ? "default" : "outline"}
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
      {active === "counts" ? <CountsTab /> : <PartsTab />}
      {creating && <CreatePartForm onDismiss={() => setCreating(false)} />}
      {receiving && <ReceivePartsForm onDismiss={() => setReceiving(false)} />}
      {counting && <CountStockForm onDismiss={() => setCounting(false)} />}
    </ModulePage>
  );
}

/** Stock › Parts: the part picker, the part it found, and the list. */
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
  // Not strict, as on Counts: the tab follows the address before its route is the active match.
  const show = useSearch({ strict: false, select: (search) => ("show" in search ? search.show : undefined) });
  const shown: PartsShown = show === "all" ? "all" : "active";
  const [picked, setPicked] = useState<PartChoice | null>(null);
  const [editing, setEditing] = useState<InventoryItem | undefined>(undefined);

  const itemsQuery = useInventoryItems(shown === "all" ? { includeInactive: true } : {});
  const items = itemsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const columns = usePartColumns();
  const pickedItem = useInventoryItem(picked?.id);

  const rowActions = (item: InventoryItem): DataTableRowAction<InventoryItem>[] =>
    canEdit
      ? [{ key: "edit", label: label("update-inventory-item"), icon: Pencil, onSelect: () => setEditing(item) }]
      : [];

  return (
    <>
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
            void navigate({ to: "/stock/parts", replace: true, search: next === "all" ? { show: "all" } : {} })
          }
          options={[
            { key: "active", label: t("stock.parts.filters.active") },
            { key: "all", label: t("stock.parts.filters.all") },
          ]}
        />
      </div>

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
                <EmptyState icon={<Package className="size-7" aria-hidden />} message={t("stock.parts.empty")} />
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
  // Not strict: the screen switches tabs by its address, and for a moment on
  // the way here the counts route is not the active match yet.
  const status = useSearch({ strict: false, select: (search) => ("status" in search ? search.status : undefined) });
  const shown: CountsShown = status === "APPROVED" || status === "REJECTED" ? status : "SUBMITTED";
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
