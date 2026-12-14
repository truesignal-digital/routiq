import { categoriesQueryOptions } from "../categories/useCategories.js";
import { canReadStock } from "../stock/permissions.js";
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
