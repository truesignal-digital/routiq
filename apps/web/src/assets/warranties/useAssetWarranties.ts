import { queryOptions, useQuery } from "@tanstack/react-query";
import type { AssetWarrantiesReadResponse } from "@routiq/contracts";
import { useActiveSession } from "../../auth/store.js";
import { authed } from "../../lib/list-query.js";
import { fetchAssetWarranties } from "../api.js";

/** Every warranty written for one vehicle, replaced versions included (#767). */
export function useAssetWarranties(assetId: string) {
  const session = useActiveSession();
  return useQuery(assetWarrantiesQueryOptions(session?.workspaceSlug, assetId));
}

export function assetWarrantiesQueryOptions(workspaceSlug: string | undefined, assetId: string) {
  return queryOptions<AssetWarrantiesReadResponse>({
    queryKey: ["ws", workspaceSlug, "asset", assetId, "warranties"],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchAssetWarranties(token, assetId, signal)),
  });
}
