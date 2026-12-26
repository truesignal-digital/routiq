import { queryOptions, useQuery } from "@tanstack/react-query";
import type { AssetCodes } from "@routiq/contracts";
import { useActiveSession } from "../../auth/store.js";
import { authed } from "../../lib/list-query.js";
import { useBranchScopedParams } from "../../shell/branch-scope.js";
import { fetchAssetCodes, type AssetCodesParams } from "../api.js";

/** The printed code of every vehicle in the shell's branch (`/v1/assets/codes`, #768). */
export function useAssetCodes() {
  const session = useActiveSession();
  return useQuery(assetCodesQueryOptions(session?.workspaceSlug, useBranchScopedParams<AssetCodesParams>({})));
}

/** One vehicle's, whichever branch the shell is on. */
export function useAssetCode(assetId: string) {
  const session = useActiveSession();
  return useQuery(assetCodesQueryOptions(session?.workspaceSlug, { assetId }));
}

/** Under the assets key, so a corrected plate reaches the label. */
export function assetCodesQueryOptions(workspaceSlug: string | undefined, params: AssetCodesParams) {
  return queryOptions<AssetCodes>({
    queryKey: ["ws", workspaceSlug, "assets", "codes", params],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchAssetCodes(token, params, signal)),
  });
}
