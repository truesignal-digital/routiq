import type { Role } from "@routiq/contracts";
import { and, asc, eq, isNull } from "drizzle-orm";
import { memberships, principals } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";

/** Somebody who can act today: a person, still a member, whose account is on. */
export interface Member {
  membershipId: string;
  principalId: string;
  displayName: string;
  role: Role;
  allBranches: boolean;
  branchIds: string[];
}

export function activeMembers(tx: TenantTx, workspaceId: string): Promise<Member[]> {
  return tx
    .select({
      membershipId: memberships.id,
      principalId: memberships.principalId,
      displayName: principals.displayName,
      role: memberships.role,
      allBranches: memberships.allBranches,
      branchIds: memberships.branchIds,
    })
    .from(memberships)
    .innerJoin(principals, eq(principals.id, memberships.principalId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(principals.principalType, "HUMAN"),
        isNull(memberships.deactivatedAt),
        isNull(principals.disabledAt),
      ),
    )
    .orderBy(asc(principals.displayName), asc(memberships.id));
}

/** Direction covers every branch, whatever its row says (ADR-0009), as in auth/context.ts. */
export function coversBranch(member: Pick<Member, "role" | "allBranches" | "branchIds">, branchId: string): boolean {
  return member.role === "DIRECTOR" || member.allBranches || member.branchIds.includes(branchId);
}
