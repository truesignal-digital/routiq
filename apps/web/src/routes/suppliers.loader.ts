import { ALL_SUPPLIERS, suppliersQueryOptions } from "../suppliers/useSuppliers.js";
import { ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/** The Suppliers list as SuppliersScreen first asks for it: everyone, no search. */
export async function suppliers(args: LoaderArgs): Promise<void> {
  const { client, slug } = await scope(args);
  await settle(ensureList(client, suppliersQueryOptions(slug, ALL_SUPPLIERS)));
}
