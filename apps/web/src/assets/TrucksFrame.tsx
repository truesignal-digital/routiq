import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { OpenByNumber } from "./OpenByNumber.js";
import { canManageAssets } from "./permissions.js";
import { activeTrucksTab, TRUCKS_TAB_PATH, visibleTrucksTabs, type TrucksTab } from "./trucksTabs.js";

/**
 * The Trucks page (#665, dashboards.html#trucks): one header and one tab bar
 * over Overview, the list and the fleet's Documents. The tabs are child
 * routes, so the header stays put and each tab has its own address. The shell
 * opens it only while Assets is on (`ModulePageGate`).
 */
export function TrucksFrame() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const canManage = canManageAssets(me?.role, me?.enabledModules);

  const active = activeTrucksTab(pathname);

  const tabs: ModulePageTab<TrucksTab>[] = visibleTrucksTabs(me?.role, me?.enabledModules).map((tab) => ({
    key: tab,
    label: t(`assets.page.tabs.${tab}`),
    to: TRUCKS_TAB_PATH[tab],
  }));

  return (
    <ModulePage
      title={t("assets.title")}
      tabsLabel={t("assets.page.tabs.label")}
      tabs={tabs}
      active={active}
      action={
        canManage ? (
          <Link to="/assets/new" className={buttonVariants()}>
            <Plus aria-hidden />
            {label("register-asset")}
          </Link>
        ) : undefined
      }
    >
      {/* On a computer the list has its own search box in view; on a phone that one is folded into the filters. */}
      {active !== "documents" && <OpenByNumber className={cn("mb-5", active === "list" && "md:hidden")} />}
      <Outlet />
    </ModulePage>
  );
}
