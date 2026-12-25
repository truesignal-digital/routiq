import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { assetDisplayName } from "./display.js";
import { useAssets } from "./useAssets.js";

/**
 * The whole fleet, labelled as the entries filter labels it. Stopping at the
 * first keyset page would hide assets an operator needs to charge a cost to;
 * pilot fleets are tens of rows, so draining the cursor costs a request or two.
 *
 * `branchId` is what the caller means by "fleet": omitted, the picker follows
 * the shell's agency like the list it filters; `ALL_BRANCHES` covers the whole
 * scope, which is what a command form needs — the ambient branch narrows
 * collections, never what a command may reference.
 */
export function useAssetOptions(
  branchId?: string,
): Array<{ value: string; label: string; detail: string | undefined; grounded: boolean; mine: boolean }> {
  const { t } = useTranslation();
  const assetsQuery = useAssets(branchId === undefined ? {} : { branchId });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = assetsQuery;

  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return useMemo(
    () =>
      (assetsQuery.data?.pages.flatMap((page) => page.items) ?? []).map((asset) => {
        const name = assetDisplayName(asset);
        return {
          value: asset.id,
          grounded: asset.grounded,
          detail: asset.registrationNumber ?? undefined,
          mine: asset.mine === true,
          label:
            name === asset.assetCode
              ? asset.assetCode
              : t("finance.entries.filters.assetOption", {
                  code: asset.assetCode,
                  name,
                }),
        };
      }),
    [assetsQuery.data, t],
  );
}
