import type { StockMovementKind, TransferOrderStatus } from "@routiq/contracts";
import { categoriesQueryOptions } from "../categories/useCategories.js";
import { canReadCounts, canReadStock, canReadTransfers, canSeeStockValue } from "../stock/permissions.js";
import { stockOpenWorkQueryOptions } from "../stock/useStockOpenWork.js";
import type { CountStanding } from "../stock/count-standing.js";
import { stockCountsQueryOptions, type StockCountsParams } from "../stock/useStockCounts.js";
import {
  stockLedgerQueryOptions,
  stockLevelsParams,
  stockLevelsQueryOptions,
  stockSummaryQueryOptions,
  type PartsShown,
  type StockLedgerParams,
} from "../stock/useStockOverview.js";
import { transferOrderQueryOptions, transferOrdersQueryOptions, type TransferOrdersParams } from "../stock/useTransferOrders.js";
import { scopedParams } from "../shell/branch-scope.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/** Stock › Overview (#760): figures, open work, balances and latest changes, for the roles that read the store's value. */
export async function stockOverview(args: LoaderArgs): Promise<void> {
  const { client, slug, me, branch } = await scope(args);
  if (!canSeeStockValue(me?.role)) return;
  const scoped = scopedParams({}, branch);
  await settle(
    ensure(client, stockSummaryQueryOptions(slug, scoped)),
    ensure(client, stockOpenWorkQueryOptions(slug, scoped)),
    ensureList(client, stockLevelsQueryOptions(slug, scoped)),
    ensureList(client, stockLedgerQueryOptions(slug, scoped)),
  );
}

/**
 * Stock › Parts (#753, #760): the levels under the URL's filter, and the part
 * categories the create form offers.
 */
export async function stockParts(args: LoaderArgs & { deps: { show?: Exclude<PartsShown, "active"> | undefined; q?: string | undefined } }): Promise<void> {
  const { client, slug, me, branch } = await scope(args);
  if (!canReadStock(me?.role)) return;
  await settle(
    ensureList(client, stockLevelsQueryOptions(slug, scopedParams(stockLevelsParams(args.deps.show, args.deps.q), branch))),
    // The Parts tab opens on the open work for a role without an Overview.
    ...(canSeeStockValue(me?.role) ? [] : [ensure(client, stockOpenWorkQueryOptions(slug, scopedParams({}, branch)))]),
    ensure(client, categoriesQueryOptions(slug, "PART_CATEGORY")),
  );
}

/** Stock › Counts (#759): the counts the URL's filter shows, every one without it. */
export async function stockCounts(
  args: LoaderArgs & { deps: { status?: CountStanding | undefined } },
): Promise<void> {
  const { client, slug, me, branch } = await scope(args);
  if (!canReadCounts(me?.role)) return;
  await settle(ensureList(client, stockCountsQueryOptions(slug, scopedParams<StockCountsParams>({ standing: args.deps.status }, branch))));
}

/** Stock › Movements: every movement of the store under the URL's kind and item. */
export async function stockMovements(
  args: LoaderArgs & { deps: { kind?: StockMovementKind | undefined; part?: string | undefined } },
): Promise<void> {
  const { client, slug, me, branch } = await scope(args);
  if (!canReadStock(me?.role)) return;
  const { kind, part } = args.deps;
  const params: StockLedgerParams = {
    ...(kind === undefined ? {} : { kind }),
    ...(part === undefined ? {} : { itemId: part }),
  };
  await settle(ensureList(client, stockLedgerQueryOptions(slug, scopedParams(params, branch))));
}

/** Stock › Transfer orders: the transfers the URL's filter shows. */
export async function transferOrders(
  args: LoaderArgs & { deps: { status?: TransferOrderStatus | undefined } },
): Promise<void> {
  const { client, slug, me, branch } = await scope(args);
  if (!canReadTransfers(me?.role)) return;
  await settle(ensureList(client, transferOrdersQueryOptions(slug, scopedParams<TransferOrdersParams>({ status: args.deps.status }, branch))));
}

export async function transferOrder(args: LoaderArgs & { params: { transferId: string } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadTransfers(me?.role)) return;
  await settle(ensure(client, transferOrderQueryOptions(slug, args.params.transferId)));
}
