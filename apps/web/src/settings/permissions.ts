import { canManageCompanySettings, type ModuleCode, type Role } from "@routiq/contracts";

/**
 * Company settings are the Director's and the Administrators' (ADR-0013,
 * #711), the same list the server checks.
 */
export { canManageCompanySettings };

const MODULES_WITH_APPROVALS: readonly ModuleCode[] = ["FINANCE", "MAINTENANCE", "PURCHASING"];

/**
 * role-config: the Company settings row. The page is core and holds what needs
 * an approval: money entries, work orders and purchase orders. A company with
 * none of those modules has nothing to set there.
 */
export function showsCompanySettingsRow(role: Role, enabledModules: readonly ModuleCode[]): boolean {
  return (
    canManageCompanySettings(role) &&
    MODULES_WITH_APPROVALS.some((code) => enabledModules.includes(code))
  );
}
