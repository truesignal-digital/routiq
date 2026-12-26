import { useInfiniteQuery } from "@tanstack/react-query";
import type { SupplierListItem, SupplierStatus } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { listQueryOptions } from "../lib/list-query.js";

export interface SupplierListPage {
  items: SupplierListItem[];
  nextCursor: string | null;
}

/** `GET /v1/suppliers` (ADR-0016): workspace-wide, so no branch rides along. */
export interface UseSuppliersParams {
  /** Part of the name, the type or the town; the server ignores case and spacing. */
  q?: string;
  /** A supplier type's code. */
  kind?: string;
  status?: SupplierStatus;
  /** The Suppliers list sends it; the pickers offer active suppliers only. */
  includeInactive?: "true";
}

export async function fetchSuppliers(
  token: string,
  params: UseSuppliersParams & { cursor?: string } = {},
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<SupplierListPage> {
  const url = new URL("/v1/suppliers", window.location.origin);
  if (params.q) url.searchParams.append("q", params.q);
  if (params.kind) url.searchParams.append("kind", params.kind);
  if (params.status) url.searchParams.append("status", params.status);
  if (params.includeInactive) url.searchParams.append("includeInactive", params.includeInactive);
  if (params.cursor) url.searchParams.append("cursor", params.cursor);
  const response = await fetchImpl(url.pathname + url.search, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`SUPPLIERS_${response.status}`);
  const body: unknown = await response.json();
  if (!isSupplierListPage(body)) throw new Error("SUPPLIERS_SHAPE");
  return body;
}

export function isSupplierListPage(value: unknown): value is SupplierListPage {
  if (typeof value !== "object" || value === null) return false;
  const page = value as { items?: unknown; nextCursor?: unknown };
  return (
    Array.isArray(page.items) &&
    page.items.every(isSupplierListItem) &&
    (page.nextCursor === null || typeof page.nextCursor === "string")
  );
}

const CONTACT = ["contactName", "phone", "email", "address", "town", "locationNote"] as const;

function isSupplierListItem(value: unknown): value is SupplierListItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<Record<keyof SupplierListItem, unknown>>;
  return (
    typeof item.id === "string" &&
    typeof item.displayName === "string" &&
    typeof (item.type as { code?: unknown } | undefined)?.code === "string" &&
    CONTACT.every((field) => item[field] === null || typeof item[field] === "string") &&
    typeof item.active === "boolean" &&
    typeof item.rowVersion === "number"
  );
}

/** The Suppliers list before anyone filters it: every supplier, the inactive ones marked. */
export const ALL_SUPPLIERS: UseSuppliersParams = { includeInactive: "true" };

/** The suppliers matching `params`, a keyset page at a time. */
export function useSuppliers(params: UseSuppliersParams = {}, enabled = true) {
  const session = useActiveSession();
  const options = suppliersQueryOptions(session?.workspaceSlug, params);
  return useInfiniteQuery({ ...options, enabled: enabled && options.enabled !== false });
}

/** Shared by the Suppliers list, its loader and the pickers: one cache entry per search. */
export function suppliersQueryOptions(workspaceSlug: string | undefined, params: UseSuppliersParams) {
  return listQueryOptions(["ws", workspaceSlug, "suppliers", params], workspaceSlug, params, fetchSuppliers);
}
