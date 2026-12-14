import { useVehicle } from "@/vehicle/context.js";
import { IssuePartsForm } from "./IssuePartsForm.js";

/**
 * The vehicle's Issue parts action (#758): the parts go straight to this
 * vehicle, from the store of its branch. The vehicle panel draws it through
 * the Stock manifest's `vehicleForms`.
 */
export function VehicleIssueParts() {
  const { asset, pinnedLabel, panel, refresh } = useVehicle();
  return (
    <IssuePartsForm
      surface="panel"
      target={{ kind: "vehicle", assetId: asset.id, label: pinnedLabel, branchCode: asset.branch.code }}
      onDone={() => void refresh()}
      onDismiss={panel.closeForm}
    />
  );
}
