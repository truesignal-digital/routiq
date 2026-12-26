import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import type { AuthContext } from "../auth/types.js";
import { transferOrderLines, transferOrders } from "../db/schema.js";
import type { TenantTx } from "../db/tenant.js";
import { branchInScope } from "./stock-scope.js";

/**
 * What a dispatched line still carries, in units or in francs: what left the
 * source store, less what entered the destination store, less what was settled
 * as back at the source, lost or damaged. A settlement back at the source also
 * writes a TRANSFER_IN, into the source store; it counts here once, as the
 * settlement.
 */
function stillCarried(movement: SQL, settled: SQL): SQL {
  return sql`(
    coalesce((
      select -sum(${movement}) from stock_movements m
      where m.workspace_id = ${transferOrderLines.workspaceId} and m.transfer_order_line_id = ${transferOrderLines.id}
        and (m.kind = 'TRANSFER_OUT' or m.location_id = ${transferOrders.destinationStoreId})
    ), 0)
    - coalesce((
      select sum(${settled}) from transfer_settlements s
      where s.workspace_id = ${transferOrderLines.workspaceId} and s.transfer_line_id = ${transferOrderLines.id}
    ), 0)
  )`;
}

/** The units of one dispatched line still between the stores. */
export const lineInTransitSql = stillCarried(sql`m.quantity`, sql`s.quantity`);
const value = stillCarried(sql`m.value_minor`, sql`s.value_minor`);

/**
 * Goods between two stores, per item: on no shelf, and in no store's value.
 * `outgoing` left the stores in view, `incoming` is on its way to them; seen
 * from the whole company the two are the same goods. The value stays with the
 * source branch until the arrival is confirmed, as it does in Money.
 */
export function inTransitPerItem(tx: TenantTx, auth: AuthContext, branchId?: string) {
  const fromHere = branchInScope(transferOrders.sourceBranchId, auth, branchId);
  const toHere = branchInScope(transferOrders.destinationBranchId, auth, branchId);
  return tx
    .select({
      itemId: transferOrderLines.itemId,
      outgoing: sql<string>`coalesce(sum(${lineInTransitSql}) filter (where ${fromHere}), 0)`.as("outgoing"),
      incoming: sql<string>`coalesce(sum(${lineInTransitSql}) filter (where ${toHere}), 0)`.as("incoming"),
      carriedValue: sql<string>`coalesce(sum(${value}) filter (where ${fromHere}), 0)`.as("carried_value"),
    })
    .from(transferOrderLines)
    .innerJoin(
      transferOrders,
      and(
        eq(transferOrders.workspaceId, transferOrderLines.workspaceId),
        eq(transferOrders.id, transferOrderLines.transferId),
      ),
    )
    .where(
      and(
        eq(transferOrderLines.workspaceId, auth.workspaceId),
        isNotNull(transferOrders.dispatchedAt),
        sql`(${fromHere} or ${toHere})`,
      ),
    )
    .groupBy(transferOrderLines.itemId)
    .as("in_transit");
}
