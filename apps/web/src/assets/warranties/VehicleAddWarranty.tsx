import { useVehicle } from "@/vehicle/context.js";
import { WarrantyForm } from "./WarrantyForm.js";

/** The vehicle's Add a warranty action (#767), drawn through the Assets manifest's `vehicleForms`. */
export function VehicleAddWarranty() {
  const { asset, pinnedLabel, panel, refresh } = useVehicle();
  return (
    <WarrantyForm
      pinnedAssetId={asset.id}
      pinnedAssetLabel={pinnedLabel}
      onDone={() => void refresh()}
      onDismiss={panel.closeForm}
    />
  );
}
