import { Navigate, Outlet, useChildMatches } from "@tanstack/react-router";
import { House } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActionList } from "@/action/ActionList.js";
import { useMeContext } from "@/auth/me.js";
import { MetricStrip } from "@/components/metric-strip.js";
import { EmptyState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { canOpenEntriesList, showsDashboardOverview, showsFleetCard, showsToDoPage } from "@/dashboard/cards.js";
import { useDashboard } from "@/dashboard/useDashboard.js";
import { ThemeProposal } from "@/settings/ThemeProposal.js";
import { roleLanding } from "@/shell/landing.js";
import { visibleSectionGroups } from "@/shell/sections.js";

/**
 * Home. Who reads money opens on the page the Money module draws for their
 * role (#666); everyone else, and a company without that module, keeps what
 * they can start and the fleet.
 */
export function DashboardScreen() {
  const { t } = useTranslation();
  const me = useMeContext();
  const path = useHomePath();
  // The technician opens on the Maintenance Overview (#665).
  const landing = roleLanding(me?.role, me?.enabledModules);
  if (landing !== "/") return <Navigate to={landing} replace />;
  if (me === undefined) return <LoadingState label={t("home.loading")} />;
  // role-config: who gets the company's figures, and every page under Home, is `showsDashboardOverview`; To do is `showsToDoPage`.
  if (showsDashboardOverview(me.role, me.enabledModules)) return <Outlet />;
  if (path === "/to-do" && showsToDoPage(me.role, me.enabledModules)) return <Outlet />;
  if (path !== "/") return <Navigate to="/" replace />;
  if (canOpenEntriesList(me.role, me.enabledModules)) return <Outlet />;
  return <HomeWithoutMoney />;
}

/**
 * The page rendered under Home. Read from the matched child, not the address:
 * while a link out of Home loads, the address has already moved on and this
 * page is still the one on screen.
 */
function useHomePath(): string {
  return useChildMatches({ select: (matches) => matches[0]?.pathname ?? "/" });
}

function HomeWithoutMoney() {
  const { t } = useTranslation();
  const me = useMeContext();
  const showFleet = showsFleetCard(me?.enabledModules);
  const dashboard = useDashboard(undefined, showFleet);
  const fleet = dashboard.data?.assets;
  if (!showFleet) {
    // The fleet has no role gate: without it the modules behind Home are off (#622).
    const hasCompanyPages = visibleSectionGroups(me?.role, me?.enabledModules ?? []).some(({ key }) => key === "company");
    return (
      <PageContainer>
        <PageHeader title={t("home.title")} />
        <div className="mt-4 empty:hidden">
          <ThemeProposal />
        </div>
        <EmptyState
          className="mt-6"
          icon={<House className="size-7" aria-hidden />}
          message={t(hasCompanyPages ? "home.empty.modulesOffCompanyPages" : "home.empty.modulesOff")}
        />
      </PageContainer>
    );
  }
  return (
    <PageContainer>
      <PageHeader title={t("home.title")} />
      <div className="mt-4 flex flex-col gap-5">
        <ThemeProposal />
        <ActionList />
        <MetricStrip
          tiles={[
            {
              id: "assets",
              label: t("home.cards.assets.title"),
              link: { to: "/assets" },
              value: fleet === undefined ? null : String(fleet.byStatus.IN_SERVICE),
              ...(fleet === undefined ? {} : { hint: t("home.cards.assets.description", { count: fleet.total }) }),
            },
          ]}
          isPending={dashboard.isPending}
          isError={dashboard.isError}
        />
      </div>
    </PageContainer>
  );
}
