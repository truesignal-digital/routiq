import { canManageCompanySettings, type ModuleCode } from "@routiq/contracts";

/**
 * Company settings are the Director's and the Administrators' (ADR-0013,
 * #711), the same list the server checks. The page is core: it stays whatever
 * the company's modules are (#708).
 */
export { canManageCompanySettings };

const MODULES_WITH_APPROVALS: readonly ModuleCode[] = ["FINANCE", "MAINTENANCE", "PURCHASING"];

/** Money entries, work orders and purchase orders are what an approval holds; with none on, there is nothing to set. */
export function hasApprovals(enabledModules: readonly ModuleCode[]): boolean {
  return MODULES_WITH_APPROVALS.some((code) => enabledModules.includes(code));
}
