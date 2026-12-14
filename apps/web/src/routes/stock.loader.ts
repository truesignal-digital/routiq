import { categoriesQueryOptions } from "../categories/useCategories.js";
import { canReadCounts, canReadStock } from "../stock/permissions.js";
import { stockCountsQueryOptions } from "../stock/useStockCounts.js";
import { inventoryItemsQueryOptions } from "../stock/useInventoryItems.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/**
 * Stock › Parts (#753): the list under the URL's filter, and the part
 * categories the create form offers.
 */
export async function stockParts(args: LoaderArgs & { deps: { show?: "all" | undefined } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadStock(me?.role)) return;
  await settle(
    ensureList(client, inventoryItemsQueryOptions(slug, args.deps.show === "all" ? { includeInactive: true } : {})),
    ensure(client, categoriesQueryOptions(slug, "PART_CATEGORY")),
  );
}

/** Stock › Counts (#759): the counts the URL's filter shows, waiting ones by default. */
export async function stockCounts(
  args: LoaderArgs & { deps: { status?: "APPROVED" | "REJECTED" | undefined } },
): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadCounts(me?.role)) return;
  await settle(ensureList(client, stockCountsQueryOptions(slug, { status: args.deps.status ?? "SUBMITTED" })));
}
