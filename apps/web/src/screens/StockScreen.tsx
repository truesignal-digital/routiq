import { useState } from "react";
import { Navigate, Outlet, useMatches } from "@tanstack/react-router";
import { ClipboardCheck, Package, PackagePlus, ShoppingCart } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { PAGE_TABS } from "@/modules/manifest.js";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { PermissionDenied } from "@/components/permission-denied.js";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { useStartOrder } from "@/purchasing/useStartOrder.js";
import { CountsTab } from "@/stock/Counts.js";
import { CountStockForm } from "@/stock/CountStockForm.js";
import { MovementsTab } from "@/stock/Movements.js";
import { PartsTab } from "@/stock/PartsTab.js";
import {
  canCountStock,
  canReadCounts,
  canReadPurchaseOrders,
  canReadStock,
  canReadTransfers,
  canReceiveStock,
  canSeeStockValue,
} from "@/stock/permissions.js";
import { ReceivePartsForm } from "@/stock/ReceivePartsForm.js";
import { StockOverview } from "@/stock/StockOverview.js";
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
  const isMobile = useIsMobile();
  const me = useMeContext();
  const canReceive = canReceiveStock(me?.role);
  // role-config: the Overview is the store's value, which the Technicien does not read (Proposed 2).
  const seesValue = canSeeStockValue(me?.role);
  // role-config: the Administrateur and the Technicien count; Direction reads counts to decide them.
  const canCount = canCountStock(me?.role);
  const showCounts = canReadCounts(me?.role);
  const showOrders = canReadPurchaseOrders(me?.role, me?.enabledModules);
  const [starting, setStarting] = useState<"receive" | "count" | undefined>(undefined);
  const { mayOrder, order, form: orderForm } = useStartOrder();
  const [startSlot, setStartSlot] = useState<HTMLElement | null>(null);
  const tab = stockTabOf(useMatches({ select: (matches) => matches.at(-1)?.routeId }));

  if (me !== undefined && !canReadStock(me.role)) {
    return <PermissionDenied title={t("stock.title")} icon={<Package className="size-7" aria-hidden />} code="ROLE_FORBIDDEN" />;
  }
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
              <>
                {tab === "overview" && mayOrder && (
                  <Button type="button" variant="outline" onClick={() => order()}>
                    <ShoppingCart className="size-4" aria-hidden />
                    {label("submit-purchase-order", "short")}
                  </Button>
                )}
                <Button type="button" onClick={() => setStarting("receive")}>
                  <PackagePlus className="size-4" aria-hidden />
                  {/* Beside "New order" on a phone, the short word keeps both on one line. */}
                  {label("receive-stock", isMobile && tab === "overview" && mayOrder ? "short" : "label")}
                </Button>
              </>
            )
      }
    >
      {tab === "overview" && <StockOverview />}
      {tab === "parts" && <PartsTab />}
      {tab === "movements" && <MovementsTab />}
      {tab === "counts" && <CountsTab />}
      {(tab === "orders" || tab === "transfers") && (
        <PageStartProvider value={startSlot}>
          <Outlet />
        </PageStartProvider>
      )}
      {orderForm}
      {starting === "receive" && <ReceivePartsForm onDismiss={() => setStarting(undefined)} />}
      {starting === "count" && <CountStockForm onDismiss={() => setStarting(undefined)} />}
    </ModulePage>
  );
}
