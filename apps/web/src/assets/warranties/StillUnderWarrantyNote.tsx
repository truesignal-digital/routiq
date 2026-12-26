import { useTranslation } from "react-i18next";
import { formatDate } from "@/lib/format.js";
import { useMeContext } from "../../auth/me.js";
import { Note } from "../../vehicle/parts.js";
import { canViewWarranties } from "../permissions.js";
import { useAssetWarranties } from "./useAssetWarranties.js";

/** Every warranty that covers a vehicle today, so nobody pays for a repair its supplier owes (#960). It never blocks. */
export function StillUnderWarrantyNote({ assetId }: { assetId: string }) {
  const me = useMeContext();
  return canViewWarranties(me?.role, me?.enabledModules) ? <InForce assetId={assetId} /> : null;
}

function InForce({ assetId }: { assetId: string }) {
  const { t, i18n } = useTranslation();
  const { data, isError } = useAssetWarranties(assetId);
  if (isError) return <Note>{t("assets.warranties.loadFailed")}</Note>;
  const inForce = (data?.warranties ?? []).filter(({ state }) => state === "IN_FORCE");
  if (inForce.length === 0) return null;

  return (
    <Note tone="covered">
      {inForce.map(({ id, endDate, kmLimit, supplier }) => {
        const cover = { date: formatDate(endDate, i18n.language), supplier: supplier.name };
        return (
          <span key={id} className="block">
            {kmLimit === null
              ? t("assets.warranties.stillUnder", cover)
              : t("assets.warranties.stillUnderOrKm", { ...cover, km: kmLimit })}
          </span>
        );
      })}
      {inForce.some(({ kmUnknown }) => kmUnknown) && (
        <span className="mt-1 block">{t("assets.warranties.kmUnknownShort")}</span>
      )}
    </Note>
  );
}
