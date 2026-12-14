import { suppliersQueryOptions } from "../suppliers/useSuppliers.js";
import { ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/** The Suppliers list as SuppliersScreen first asks for it: active suppliers, no search. */
export async function suppliers(args: LoaderArgs): Promise<void> {
  const { client, slug } = await scope(args);
  await settle(ensureList(client, suppliersQueryOptions(slug, {})));
}
