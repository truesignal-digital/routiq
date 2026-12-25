import { useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useAssetDetail } from "@/assets/useAssetDetail.js";
import { useMeContext } from "@/auth/me.js";
import { RecordSheet } from "@/components/command-form.js";
import { parsePanel } from "@/vehicle/model.js";
import { RecordPages } from "@/vehicle/panel/RecordPanel.js";
import { PanelLoading, PanelMissing } from "@/vehicle/panel/shared.js";
import { useIssue } from "@/vehicle/useVehicle.js";
import { VehicleProvider } from "@/vehicle/VehicleProvider.js";
import { useWorkOrder } from "./useMaintenance.js";

/**
 * The problem or repair the address names, read over the list it was opened
 * from (ADR-0018): the vehicle page's own panel, on the vehicle the record is
 * about.
 */
export function MaintenanceRecordPanel() {
  const navigate = useNavigate();
  const me = useMeContext();
  const shown = parsePanel(useSearch({ strict: false }).panel);
  const issue = useIssue(shown?.kind === "issue" ? shown.id : "", shown?.kind === "issue");
  const workOrder = useWorkOrder(shown?.kind === "work_order" ? shown.id : undefined);
  const record = shown?.kind === "issue" ? issue : shown?.kind === "work_order" ? workOrder : undefined;

  // Kept while a record followed from this one loads, so the panel's way back survives.
  const [assetId, setAssetId] = useState<string>();
  const named = record?.data?.asset.id;
  if (named !== undefined && named !== assetId) setAssetId(named);
  const vehicle = useAssetDetail(assetId ?? "", assetId !== undefined);
  const failed = record?.isError === true ? record : vehicle.isError ? vehicle : undefined;

  const close = () =>
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({ ...previous, panel: undefined }),
      replace: true,
    });

  return (
    <RecordSheet open={shown !== undefined} onClose={close} closesOnBack={false}>
      {assetId !== undefined && vehicle.data !== undefined && me !== undefined ? (
        <VehicleProvider asset={vehicle.data} me={me}>
          <RecordPages />
        </VehicleProvider>
      ) : record === undefined || failed !== undefined ? (
        <PanelMissing onRetry={failed && (() => void failed.refetch())} />
      ) : (
        <PanelLoading />
      )}
    </RecordSheet>
  );
}
