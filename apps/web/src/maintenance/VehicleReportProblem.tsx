import { useVehicle } from "@/vehicle/context.js";
import { ReportIssueForm } from "./ReportProblemForm.js";

/**
 * The vehicle's "Report a problem", filed against it alone. The vehicle panel
 * draws it through the Maintenance manifest's `vehicleForms`.
 */
export function VehicleReportProblem() {
  const { asset, pinnedLabel, panel, refresh } = useVehicle();
  return (
    <ReportIssueForm
      surface="panel"
      pinnedAssetId={asset.id}
      pinnedAssetLabel={pinnedLabel}
      onDone={() => void refresh()}
      onDismiss={panel.closeForm}
    />
  );
}
