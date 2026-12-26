import { Outlet, useParams, useRouterState, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Lock, Truck } from "lucide-react";
import type { AssetDetail } from "@routiq/contracts";
import { useAssetDetail } from "@/assets/useAssetDetail.js";
import { useMeContext, type MeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { PermissionDenied } from "@/components/permission-denied.js";
import { contributes } from "@/modules/manifest.js";
import { useVehicle } from "./context.js";
import { VehicleHeader } from "./header/IdentityStrip.js";
import { VehicleStatusBlock } from "./header/StatusBlock.js";
import { RecordPanel } from "./panel/RecordPanel.js";
import { VehicleProvider } from "./VehicleProvider.js";
import { activeTab, VehicleTabsNav } from "./VehicleTabsNav.js";

/**
 * The vehicle workspace (#44): identity and status on top, the sections as
 * child routes, one record panel for any record, and every action in one
 * catalogue. Loading, failure and not-found look like the rest of the app.
 */
export function VehicleWorkspaceScreen() {
  const { t } = useTranslation();
  const { assetId } = useParams({ from: "/app/assets/$assetId" });
  const { company } = useSearch({ from: "/app/assets/$assetId" });
  const signedInTo = useActiveSession()?.workspaceSlug;
  const me = useMeContext();
  const assetQuery = useAssetDetail(assetId);

  if (assetQuery.isPending || me === undefined) {
    return (
      <PageContainer>
        <LoadingState label={t("assets.detail.loading")} rows={3} />
      </PageContainer>
    );
  }

  if (assetQuery.isError || assetQuery.data === undefined) {
    // Outside the caller's scope is a 404, never a 403: the vehicle simply is not theirs to see.
    const notFound = assetQuery.error?.message === "ASSET_DETAIL_404";
    return (
      <PageContainer>
        {notFound ? (
          <EmptyState
            icon={<Truck className="size-7" aria-hidden />}
            message={
              company === undefined || String(company) === signedInTo
                ? t("vehicle.page.notFound")
                : t("vehicle.page.otherCompany", { company: String(company) })
            }
          />
        ) : (
          <ErrorState
            message={t("assets.detail.loadFailed")}
            retryLabel={t("assets.retry")}
            onRetry={() => void assetQuery.refetch()}
          />
        )}
      </PageContainer>
    );
  }

  return <Workspace asset={assetQuery.data} me={me} />;
}

function Workspace({ asset, me }: { asset: AssetDetail; me: MeContext }) {
  return (
    <VehicleProvider asset={asset} me={me}>
      <PageContainer>
        <div className="space-y-2.5">
          <VehicleHeader />
          <VehicleStatusBlock />
        </div>
        <VehicleTabsNav />
        <div className="mt-5">
          <TabOutlet />
        </div>
        <RecordPanel />
      </PageContainer>
    </VehicleProvider>
  );
}

/**
 * The section the URL names, unless its module is off: a direct link to a
 * module's tab then says the module is not included, and its reads never run.
 */
function TabOutlet() {
  const { t } = useTranslation();
  const { asset, viewer } = useVehicle();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const tab = activeTab(pathname, asset.id);
  if (contributes("vehicleTabs", tab, viewer.enabledModules)) return <Outlet />;
  return (
    <PermissionDenied
      title={t(`vehicle.tabs.${tab}`)}
      icon={<Lock className="size-7" aria-hidden />}
      code="MODULE_DISABLED"
    />
  );
}
