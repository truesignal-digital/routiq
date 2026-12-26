import { useTranslation } from "react-i18next";
import { formatDate } from "@/lib/format.js";
import { withNodes } from "@/lib/with-nodes.js";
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
        const date = formatDate(endDate, i18n.language);
        return (
          <span key={id} className="mt-1 block first:mt-0">
            {withNodes(
              (slots) =>
                kmLimit === null
                  ? t("assets.warranties.stillUnder", { ...slots, date })
                  : t("assets.warranties.stillUnderOrKm", { ...slots, date, km: kmLimit }),
              { supplier: <span className="font-medium">{supplier.name}</span> },
            )}
          </span>
        );
      })}
      {inForce.some(({ kmUnknown }) => kmUnknown) && (
        <span className="mt-1 block">{t("assets.warranties.kmUnknownShort")}</span>
      )}
    </Note>
  );
}
