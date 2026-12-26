import type { ConsoleChange, ConsoleWorkspace } from "@routiq/contracts/console";
import { TOGGLEABLE_MODULE_CODES } from "@routiq/contracts";

/** A company with no module held by another: every switch can move. */
export function company(over: Partial<ConsoleWorkspace> = {}): ConsoleWorkspace {
  return {
    slug: "voyages-kamer",
    name: "Voyages Kamer",
    createdAt: "2026-07-29T09:30:00.000Z",
    presets: ["PASSENGER_TRANSPORT"],
    modules: TOGGLEABLE_MODULE_CODES.map((code) => ({ code, enabled: code !== "INVENTORY", lock: null })),
    branches: [
      { code: "DLA", name: "Douala", active: true },
      { code: "YDE", name: "Yaoundé", active: false },
    ],
    ...over,
  };
}

export function change(over: Partial<ConsoleChange> = {}): ConsoleChange {
  return {
    commandId: crypto.randomUUID(),
    occurredAt: "2026-12-24T15:05:00.000Z",
    by: "Awa Ndongo",
    change: { kind: "module", code: "FINANCE", enabled: true },
    reason: "Demande du directeur",
    ...over,
  };
}
