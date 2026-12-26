import { ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format.js";
import { useVehicle } from "../../vehicle/context.js";
import { RecordRow, RowIcon } from "../../vehicle/parts.js";
import { canViewWarranties } from "../permissions.js";
import { latestWarranties } from "./model.js";
import { useAssetWarranties } from "./useAssetWarranties.js";
import { WarrantyStatusBadge } from "./WarrantyStatusBadge.js";

/** The vehicle's warranties on its Details tab (#767); a vehicle with none shows nothing. */
export function VehicleWarrantiesCard() {
  const { asset, me } = useVehicle();
  return canViewWarranties(me.role, me.enabledModules) ? <WarrantiesCard assetId={asset.id} /> : null;
}

function WarrantiesCard({ assetId }: { assetId: string }) {
  const { t, i18n } = useTranslation();
  const { panel } = useVehicle();
  const query = useAssetWarranties(assetId);
  const warranties = latestWarranties(query.data?.warranties ?? []);
  if (!query.isError && warranties.length === 0) return null;

  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-3">
        <CardTitle>
          <h3>{t("assets.warranties.title")}</h3>
        </CardTitle>
      </CardHeader>
      {query.isError ? (
        <CardContent className="pb-4">
          <ErrorState
            message={t("assets.warranties.loadFailed")}
            retryLabel={t("assets.retry")}
            onRetry={() => void query.refetch()}
          />
        </CardContent>
      ) : (
        <ul className="divide-y border-t">
          {warranties.map((warranty) => (
            <RecordRow
              key={warranty.id}
              icon={<RowIcon icon={ShieldCheck} />}
              title={warranty.supplier.name}
              detail={
                <>
                  {warranty.note !== null && <p className="line-clamp-2">{warranty.note}</p>}
                  {warranty.kmUnknown && <p>{t("assets.warranties.kmUnknownShort")}</p>}
                </>
              }
              status={<WarrantyStatusBadge state={warranty.state} />}
              aside={
                <>
                  <p>{t("assets.warranties.until", { date: formatDate(warranty.endDate, i18n.language) })}</p>
                  {warranty.kmLimit !== null && (
                    <p className="text-xs text-muted-foreground">
                      {t("assets.warranties.untilKm", { km: warranty.kmLimit })}
                    </p>
                  )}
                </>
              }
              muted={warranty.state !== "IN_FORCE" && warranty.state !== "NOT_STARTED"}
              onOpen={() => panel.openRecord({ kind: "warranty", id: warranty.id })}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}
