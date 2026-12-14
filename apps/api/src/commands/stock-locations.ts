import type { CommandEnvelope } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { stockLocations } from "../db/schema.js";
import type { CommandContext, Tx } from "./dispatcher.js";

/** The name of every branch's first magasin (docs/specs/stock.md). */
export const DEFAULT_STOCK_LOCATION_NAME = "Magasin principal";

/**
 * The branch's default magasin, created inside the calling command's
 * transaction the first time a command needs it (receive, issue, count). A
 * branch has at most one (`stock_locations_ws_branch_default_uq`); two
 * commands racing to create it both end on the same row.
 */
export async function ensureDefaultStockLocation(
  tx: Tx,
  ctx: CommandContext,
  envelope: CommandEnvelope,
  branchId: string,
): Promise<{ id: string; created: boolean }> {
  const inserted = await tx
    .insert(stockLocations)
    .values({
      workspaceId: ctx.workspaceId,
      branchId,
      name: DEFAULT_STOCK_LOCATION_NAME,
      isDefault: true,
      createdByCommandId: envelope.commandId,
    })
    .onConflictDoNothing({
      target: [stockLocations.workspaceId, stockLocations.branchId],
      where: sql`${stockLocations.isDefault}`,
    })
    .returning({ id: stockLocations.id });
  const fresh = inserted[0];
  if (fresh !== undefined) return { id: fresh.id, created: true };

  const [existing] = await tx
    .select({ id: stockLocations.id })
    .from(stockLocations)
    .where(
      and(
        eq(stockLocations.workspaceId, ctx.workspaceId),
        eq(stockLocations.branchId, branchId),
        eq(stockLocations.isDefault, true),
      ),
    )
    .limit(1);
  if (existing === undefined) throw new Error("default stock location neither inserted nor found");
  return { id: existing.id, created: false };
}
