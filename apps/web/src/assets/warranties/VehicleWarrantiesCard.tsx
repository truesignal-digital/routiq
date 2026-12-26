import { ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useVehicle } from "../../vehicle/context.js";
import { RecordRow, RowIcon } from "../../vehicle/parts.js";
import { canViewWarranties } from "../permissions.js";
import { latestWarranties, warrantyCover } from "./model.js";
import { useAssetWarranties } from "./useAssetWarranties.js";
import { WarrantyStatusBadge } from "./WarrantyStatusBadge.js";

/** The vehicle's warranties on its Details tab (#767); a vehicle with none shows nothing. */
export function VehicleWarrantiesCard() {
  const { asset, me } = useVehicle();
  return canViewWarranties(me.role, me.enabledModules) ? <WarrantiesCard assetId={asset.id} /> : null;
}

function WarrantiesCard({ assetId }: { assetId: string }) {
  const { t, i18n } = useTranslation();
  const { panel, can, availability, runAction } = useVehicle();
  const query = useAssetWarranties(assetId);
  const warranties = latestWarranties(query.data?.warranties ?? []);
  if (!query.isError && warranties.length === 0) return null;

  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-3">
        <CardTitle>
          <h3>{t("assets.warranties.title")}</h3>
        </CardTitle>
        {can("add-warranty") && availability("add-warranty").state === "enabled" && (
          <CardAction>
            <Button variant="outline" className="desktop:h-9" onClick={() => runAction("add-warranty")}>
              {t("commands.record-warranty.label")}
            </Button>
          </CardAction>
        )}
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
                  <p>{warrantyCover(t, i18n.language, warranty)}</p>
                  {warranty.note !== null && <p className="line-clamp-2">{warranty.note}</p>}
                  {warranty.kmUnknown && <p>{t("assets.warranties.kmUnknownShort")}</p>}
                </>
              }
              status={<WarrantyStatusBadge state={warranty.state} />}
              muted={warranty.state !== "IN_FORCE" && warranty.state !== "NOT_STARTED"}
              onOpen={() => panel.openRecord({ kind: "warranty", id: warranty.id })}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}
