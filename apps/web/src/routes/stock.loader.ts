import type { StockMovementKind, TransferOrderStatus } from "@routiq/contracts";
import { categoriesQueryOptions } from "../categories/useCategories.js";
import { canReadCounts, canReadStock, canReadTransfers, canSeeStockValue } from "../stock/permissions.js";
import { stockCountsQueryOptions } from "../stock/useStockCounts.js";
import { stockLedgerQueryOptions, stockLevelsParams, stockLevelsQueryOptions, stockSummaryQueryOptions, type PartsShown } from "../stock/useStockOverview.js";
import { transferOrderQueryOptions, transferOrdersQueryOptions } from "../stock/useTransferOrders.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/** Stock › Overview (#760): the store's value, for the roles that read it. */
export async function stockOverview(args: LoaderArgs): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canSeeStockValue(me?.role)) return;
  await settle(ensure(client, stockSummaryQueryOptions(slug)));
}

/**
 * Stock › Parts (#753, #760): the levels under the URL's filter, and the part
 * categories the create form offers.
 */
export async function stockParts(args: LoaderArgs & { deps: { show?: Exclude<PartsShown, "active"> | undefined } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadStock(me?.role)) return;
  await settle(
    ensureList(client, stockLevelsQueryOptions(slug, stockLevelsParams(args.deps.show))),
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

/** Stock › Movements: every movement of the store under the URL's kind. */
export async function stockMovements(args: LoaderArgs & { deps: { kind?: StockMovementKind | undefined } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadStock(me?.role)) return;
  await settle(ensureList(client, stockLedgerQueryOptions(slug, args.deps.kind === undefined ? {} : { kind: args.deps.kind })));
}

/** Stock › Transfer orders: the transfers the URL's filter shows. */
export async function transferOrders(
  args: LoaderArgs & { deps: { status?: TransferOrderStatus | undefined } },
): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadTransfers(me?.role)) return;
  await settle(ensureList(client, transferOrdersQueryOptions(slug, { status: args.deps.status })));
}

export async function transferOrder(args: LoaderArgs & { params: { transferId: string } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadTransfers(me?.role)) return;
  await settle(ensure(client, transferOrderQueryOptions(slug, args.params.transferId)));
}
