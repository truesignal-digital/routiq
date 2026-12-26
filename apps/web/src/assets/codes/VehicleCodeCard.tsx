import { Link } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingState } from "@/components/page";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { useVehicle } from "../../vehicle/context.js";
import { isDisposed } from "../../vehicle/details/model.js";
import { NoPublicAddress } from "./NoPublicAddress.js";
import { PrintSheet } from "./PrintSheet.js";
import { useAssetCode } from "./useAssetCodes.js";
import { VehicleLabel } from "./VehicleLabel.js";

/** The vehicle's own code on its Details tab (#768); one that is sold or scrapped has none to print. */
export function VehicleCodeCard() {
  const { asset } = useVehicle();
  return isDisposed(asset.lifecycleStatus) ? null : <CodeCard assetId={asset.id} />;
}

function CodeCard({ assetId }: { assetId: string }) {
  const { t } = useTranslation();
  const query = useAssetCode(assetId);
  const vehicle = query.data?.codes?.[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h3>{t("assets.codes.one.title")}</h3>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <ErrorState
            message={t("assets.codes.error")}
            retryLabel={t("assets.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : query.data === undefined ? (
          <LoadingState label={t("assets.codes.loading")} rows={1} rowClassName="h-60" />
        ) : query.data.codes === null ? (
          <NoPublicAddress />
        ) : vehicle === undefined ? null : (
          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start sm:gap-6">
            <VehicleLabel vehicle={vehicle} className="w-56 shrink-0 rounded-lg ring-1 ring-foreground/10" />
            <div className="flex w-full flex-col gap-4 sm:max-w-md">
              <p>{t("assets.codes.one.hint")}</p>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <Button onClick={() => window.print()}>
                  <Printer aria-hidden />
                  {t("assets.codes.one.print")}
                </Button>
                <Link to="/assets/codes" className={cn(buttonVariants({ variant: "outline" }))}>
                  {t("assets.codes.one.all")}
                </Link>
              </div>
            </div>
            <PrintSheet vehicles={[vehicle]} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
