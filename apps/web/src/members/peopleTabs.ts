import type { ModuleCode, Role } from "@routiq/contracts";
import { contributes, PAGE_TABS } from "../modules/manifest.js";
import { canAdministerMembers } from "./permissions.js";

/** The People page's tabs: who works here, then who can sign in. */
export const PEOPLE_TABS = ["staff", "access"] as const;
export type PeopleTab = (typeof PEOPLE_TABS)[number];

/** The page's own address, which opens the first tab the viewer may use. */
export const PEOPLE_PATH = "/more/people";

export const PEOPLE_TAB_PATH = {
  staff: PAGE_TABS["people.staff"].to,
  access: "/more/people/access",
} as const satisfies Record<PeopleTab, string>;

/** role-config: who reads the staff list, as `/v1/persons` answers it. */
const STAFF_READERS: readonly Role[] = ["DIRECTOR", "ADMIN", "FINANCE"];

/**
 * role-config: the tabs this viewer may use, hidden never greyed. The staff
 * list comes with a module; who can sign in is core and stays when it is off.
 */
export function visiblePeopleTabs(
  role: Role | undefined,
  enabledModules: readonly ModuleCode[] | undefined,
): PeopleTab[] {
  if (role === undefined) return [];
  return PEOPLE_TABS.filter((tab) =>
    tab === "access"
      ? canAdministerMembers(role)
      : STAFF_READERS.includes(role) && contributes("pageTabs", "people.staff", enabledModules),
  );
}
