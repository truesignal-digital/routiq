import { Printer, QrCode } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "@/components/page";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { NoPublicAddress } from "./NoPublicAddress.js";
import { LABELS_PER_PAGE, PrintSheet } from "./PrintSheet.js";
import { useAssetCodes } from "./useAssetCodes.js";
import { VehicleLabel } from "./VehicleLabel.js";

/** Every vehicle's code, to print, cut out and stick on (#768). */
export function AssetCodesScreen() {
  const { t } = useTranslation();
  const query = useAssetCodes();
  const vehicles = query.data?.codes ?? [];

  return (
    <PageContainer>
      <PageHeader
        title={t("assets.codes.title")}
        actions={
          vehicles.length > 0 && (
            <Button onClick={() => window.print()}>
              <Printer aria-hidden />
              {t("assets.codes.print")}
            </Button>
          )
        }
      />
      <div className="mt-4">
        {query.isError ? (
          <ErrorState
            message={t("assets.codes.error")}
            retryLabel={t("assets.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : query.data === undefined ? (
          <LoadingState label={t("assets.codes.loading")} rowClassName="h-52" />
        ) : query.data.codes === null ? (
          <NoPublicAddress />
        ) : vehicles.length === 0 ? (
          <EmptyState icon={<QrCode className="size-7" aria-hidden />} message={t("assets.codes.empty")} />
        ) : (
          <>
            <BranchScopeLine count={vehicles.length} className="mb-1" />
            <p className="max-w-2xl text-sm text-muted-foreground">
              {t("assets.codes.hint", {
                count: vehicles.length,
                pages: Math.ceil(vehicles.length / LABELS_PER_PAGE),
              })}
            </p>
            <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {vehicles.map((vehicle) => (
                <li key={vehicle.id}>
                  <VehicleLabel vehicle={vehicle} className="h-full rounded-lg ring-1 ring-foreground/10" />
                </li>
              ))}
            </ul>
            <PrintSheet vehicles={vehicles} />
          </>
        )}
      </div>
    </PageContainer>
  );
}
