import { useQuery } from "@tanstack/react-query";
import { useActiveSession } from "../auth/store.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";
import { assetDetailQueryOptions } from "./useAssetDetail.js";
import { useAssets } from "./useAssets.js";

export interface ChosenAsset {
  /** The vehicle's home branch, where its costs are booked. */
  branchCode: string | undefined;
  lastReading: { readingType: "ODOMETER" | "HOURS"; value: number } | undefined;
  /** What its tank holds, when somebody recorded it. */
  tankLitres: number | undefined;
  /** Off the road now. False too while the vehicle's own page has not arrived. */
  offRoad: boolean;
}

/**
 * What a form needs to know of the vehicle picked in its `VehicleField`. The
 * branch comes from the list the picker already loaded, so a connection lost
 * after picking costs the last reading and never the save.
 */
export function useChosenAsset(assetId: string | undefined): ChosenAsset {
  const session = useActiveSession();
  const { data } = useAssets({ branchId: ALL_BRANCHES }, { enabled: assetId !== undefined });
  const { data: detail } = useQuery({
    ...assetDetailQueryOptions(session?.workspaceSlug, assetId ?? ""),
    enabled: assetId !== undefined && session?.workspaceSlug !== undefined,
  });
  if (assetId === undefined) {
    return { branchCode: undefined, lastReading: undefined, tankLitres: undefined, offRoad: false };
  }
  const listed = data?.pages.flatMap((page) => page.items).find((asset) => asset.id === assetId);
  const last = detail?.lastReading ?? undefined;
  return {
    branchCode: listed?.branch.code ?? detail?.branch.code,
    lastReading: last === undefined ? undefined : { readingType: last.readingType, value: last.value },
    tankLitres: detail?.tankLitres ?? undefined,
    offRoad: detail?.availability.state === "GROUNDED",
  };
}
