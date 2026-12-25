import { TODO_READER_ROLES, type ModuleCode, type Role } from "@routiq/contracts";
import { canReadFinance, canReadFinanceEntries } from "../finance/permissions.js";
import { contributes } from "../modules/manifest.js";

/**
 * What Home holds that a module can own: the fleet, and the pages built on
 * the money read (#666). The module manifests name theirs from these.
 */
export const HOME_CARD_KEYS = ["assets", "overview"] as const;
export type HomeCardKey = (typeof HOME_CARD_KEYS)[number];

/**
 * role-config: who opens Home on the company's figures (dashboards.html, "Who
 * sees what"): the ledger readers, Direction and finance for every branch, an
 * administrator for theirs. The cashier and the driver open on their own work.
 */
export function showsDashboardOverview(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  if (enabledModules === undefined) return false;
  return contributes("homeCards", "overview", enabledModules) && canReadFinance(role, enabledModules);
}

/** Whether Home may show this person entries at all: the gate the entries screen itself applies. */
export function canOpenEntriesList(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): boolean {
  return canReadFinanceEntries(role, enabledModules);
}

/** role-config: To do has a page for everyone whose own page lists what waits (`TODO_READER_ROLES`), the cashier included. */
export function showsToDoPage(role: Role | undefined, enabledModules: readonly ModuleCode[] | undefined): boolean {
  return role !== undefined && (TODO_READER_ROLES as readonly Role[]).includes(role) && canOpenEntriesList(role, enabledModules);
}

export function showsFleetCard(enabledModules: readonly ModuleCode[] | undefined): boolean {
  return contributes("homeCards", "assets", enabledModules);
}

/** role-config: a driver's first page says what became of the problems they reported. */
export function showsOwnProblems(role: Role | undefined, enabledModules: readonly ModuleCode[] | undefined): boolean {
  return role === "DRIVER" && contributes("vehicleTabs", "maintenance", enabledModules);
}

/** role-config: a driver's first page lists their own trips, when the company records trips. */
export function showsOwnTrips(role: Role | undefined, enabledModules: readonly ModuleCode[] | undefined): boolean {
  return role === "DRIVER" && contributes("vehicleTabs", "trips", enabledModules);
}
