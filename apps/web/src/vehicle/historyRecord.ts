import type { VehicleGates } from "./context.js";
import type { PanelRef } from "./model.js";

/** The record a history line or story is about, when the panel can show it to this viewer. */
export function historyRecord(subject: { entityType: string; id: string }, gates: VehicleGates): PanelRef | null {
  const { entityType, id } = subject;
  switch (entityType) {
    case "financial_entry":
      return gates.entries ? { kind: "entry", id } : null;
    case "document":
      return gates.documents ? { kind: "document", id } : null;
    case "activity":
      return gates.trips ? { kind: "trip", id } : null;
    case "meter_reading":
      return gates.trips ? { kind: "readings" } : null;
    case "operational_issue":
      return gates.maintenance ? { kind: "issue", id } : null;
    case "work_order":
      return gates.maintenance ? { kind: "work_order", id } : null;
    // The server sends these only to the roles that read warranties.
    case "vehicle_warranty":
      return { kind: "warranty", id };
    case "note":
      return { kind: "note", id };
    default:
      return null;
  }
}
