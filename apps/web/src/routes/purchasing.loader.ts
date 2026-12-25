import type { PurchaseOrderStatus } from "@routiq/contracts";
import { purchaseOrderQueryOptions, purchaseOrdersQueryOptions } from "../purchasing/usePurchaseOrders.js";
import { canReadPurchaseOrders } from "../stock/permissions.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/** Stock › Purchase orders: the orders the URL's filter shows. */
export async function purchaseOrders(
  args: LoaderArgs & { deps: { status?: PurchaseOrderStatus | undefined } },
): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadPurchaseOrders(me?.role, me?.enabledModules)) return;
  await settle(ensureList(client, purchaseOrdersQueryOptions(slug, { status: args.deps.status })));
}

export async function purchaseOrder(args: LoaderArgs & { params: { orderId: string } }): Promise<void> {
  const { client, slug, me } = await scope(args);
  if (!canReadPurchaseOrders(me?.role, me?.enabledModules)) return;
  await settle(ensure(client, purchaseOrderQueryOptions(slug, args.params.orderId)));
}
