import { useVehicle } from "@/vehicle/context.js";
import { groundingFacts, situationOf } from "@/vehicle/flow.js";
import { RepairSteps } from "./RepairSteps.js";

/**
 * The five steps under the vehicle's status, while a problem keeps it off the
 * road. The vehicle page draws them through the manifest's `vehicleStatus`.
 */
export default function VehicleRepairSteps() {
  const { asset, attention } = useVehicle();
  const grounding = groundingFacts(asset);
  const situation = situationOf(asset, attention, new Date());
  if (grounding === undefined || situation.kind !== "grounded") return null;
  const { issue, since } = grounding.grounded;
  const { phase } = situation;
  return (
    <RepairSteps
      facts={{
        problem: { status: issue.status, safetyCritical: issue.safetyCritical, reportedAt: issue.reportedAt },
        repair: grounding.workOrder ?? grounding.sentBack ?? grounding.refused ?? null,
        takenBy: issue.takenBy,
        takenAt: issue.takenAt,
        sentBack: phase === "repairDidNotHold" || phase === "completionSentBack" ? {} : null,
        offRoad: { since, until: null },
      }}
    />
  );
}
