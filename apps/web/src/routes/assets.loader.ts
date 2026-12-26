import type { AssetAvailabilityFilter } from "@routiq/contracts";
import { assetCodesQueryOptions } from "../assets/codes/useAssetCodes.js";
import { assetFilterQuery } from "../assets/display.js";
import { assetOverviewQueryOptions } from "../assets/useAssetOverview.js";
import { assetsQueryOptions, type UseAssetsParams } from "../assets/useAssets.js";
import { assetSummaryQueryOptions } from "../assets/useAssetSummary.js";
import { fleetUsageQueryOptions, PAGE_USAGE_RANGE } from "../overview/useFleetUsage.js";
import { ambientBranchId } from "../shell/branch-context.js";
import { scopedParams } from "../shell/branch-scope.js";
import { ensure, ensureList, scope, settle, type LoaderArgs } from "./scope.js";

/**
 * The list as AssetsStub first asks for it: its filters from the URL, code
 * order (#302, #665).
 */
export async function assets(
  args: LoaderArgs & {
    deps: {
      status?: "IN_SERVICE" | "ATTENTION" | undefined;
      availability?: AssetAvailabilityFilter | undefined;
      category?: string | undefined;
      search?: string | undefined;
    };
  },
): Promise<void> {
  const { client, slug, branch } = await scope(args);
  const { status, availability, category, search } = args.deps;
  await ensureList(
    client,
    assetsQueryOptions(
      slug,
      scopedParams<UseAssetsParams>(
        {
          ...(search ? { search } : {}),
          ...(category ? { category } : {}),
          ...assetFilterQuery(status ?? "ALL"),
          ...(availability === undefined ? {} : { availability }),
          sort: "assetCode:asc",
        },
        branch,
      ),
    ),
  );
}

/** The sheet of printed codes (#768). */
export async function assetCodes(args: LoaderArgs): Promise<void> {
  const { client, slug, branch } = await scope(args);
  await ensure(client, assetCodesQueryOptions(slug, scopedParams({}, branch)));
}

/**
 * The Trucks Overview's tiles and fleet board as TrucksOverview first asks for
 * them (#665, #668); its other cards load with the screen.
 */
export async function trucksOverview(args: LoaderArgs): Promise<void> {
  const { client, slug, branch } = await scope(args);
  await settle(
    ensure(client, assetOverviewQueryOptions(slug, scopedParams({}, branch))),
    ensure(client, assetSummaryQueryOptions(slug, scopedParams({}, branch))),
    ensure(client, fleetUsageQueryOptions(slug, PAGE_USAGE_RANGE, ambientBranchId(branch))),
  );
}
