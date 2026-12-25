import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { AuthContext } from "../auth/types.js";
import { stockLocations } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";

/**
 * A branch column kept to the caller's branches, and to the one branch the
 * reader asked for. The asked branch only ever narrows: one outside the
 * caller's scope matches nothing.
 */
export function branchInScope(column: PgColumn, auth: AuthContext, branchId?: string): SQL {
  const held =
    auth.branchScope === "ALL"
      ? sql`true`
      : auth.branchScope.length === 0
        ? sql`false`
        : inArray(column, [...auth.branchScope]);
  return branchId === undefined ? held : and(held, eq(column, branchId))!;
}

/**
 * The stores a caller sees are those of the branches in their scope
 * (docs/specs/stock.md, Reads): a movement in another branch's store is not
 * listed, and its detail is 404 like one that does not exist.
 */
export function storeInScope(auth: AuthContext, branchId?: string): SQL {
  return branchInScope(stockLocations.branchId, auth, branchId);
}

/**
 * Whether the caller reads every store of the workspace. An item has one
 * minimum for the whole company, so only such a caller can be told that the
 * company holds less than it.
 */
export async function seesEveryStore(tx: TenantTx, auth: AuthContext): Promise<boolean> {
  if (auth.branchScope === "ALL") return true;
  const [hidden] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(stockLocations)
    .where(and(eq(stockLocations.workspaceId, auth.workspaceId), sql`not (${storeInScope(auth)})`));
  return hidden?.count === 0;
}
