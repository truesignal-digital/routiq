import type { PersonListItem, Role } from "@routiq/contracts";

/** A person who is getting a login of their own; `rowVersion` rides on the link that follows. */
export interface LoginPerson extends Pick<PersonListItem, "id" | "displayName" | "defaultRole" | "rowVersion"> {
  branchId: string | undefined;
}

/** The app role that fits a person's usual job, where one does. */
const ROLE_OF_JOB: Partial<Record<NonNullable<PersonListItem["defaultRole"]>, Role>> = {
  DRIVER: "DRIVER",
  RELIEF: "DRIVER",
  MECHANIC: "TECHNICIAN",
};

export function suggestedRole(person: Pick<LoginPerson, "defaultRole">, offered: readonly Role[]): Role | undefined {
  const role = person.defaultRole === null ? undefined : ROLE_OF_JOB[person.defaultRole];
  return role !== undefined && offered.includes(role) ? role : undefined;
}
