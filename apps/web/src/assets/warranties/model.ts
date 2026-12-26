import type { TFunction } from "i18next";
import type { AssetWarrantyRead, WarrantyState } from "@routiq/contracts";
import { formatDate } from "@/lib/format.js";

const ORDER: Record<WarrantyState, number> = { IN_FORCE: 0, NOT_STARTED: 1, KM_PASSED: 2, EXPIRED: 2, ENDED: 2 };

/** The latest version of each warranty, those that still cover the vehicle first. */
export function latestWarranties(all: readonly AssetWarrantyRead[]): (AssetWarrantyRead & { state: WarrantyState })[] {
  return all
    .flatMap((warranty) => (warranty.state === null ? [] : [{ ...warranty, state: warranty.state }]))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

/** The versions a warranty replaced, newest first. */
export function earlierWarranties(warranty: AssetWarrantyRead, all: readonly AssetWarrantyRead[]): AssetWarrantyRead[] {
  const byId = new Map(all.map((candidate) => [candidate.id, candidate]));
  const out: AssetWarrantyRead[] = [];
  let next = warranty.supersedesWarrantyId === null ? undefined : byId.get(warranty.supersedesWarrantyId);
  while (next !== undefined && !out.includes(next)) {
    out.push(next);
    next = next.supersedesWarrantyId === null ? undefined : byId.get(next.supersedesWarrantyId);
  }
  return out;
}

/** "Until 31 December 2027 or 100,000 km"; one that was stopped says when instead. */
export function warrantyCover(
  t: TFunction,
  locale: string,
  { state, endDate, kmLimit, createdAt }: Pick<AssetWarrantyRead, "state" | "endDate" | "kmLimit" | "createdAt">,
): string {
  if (state === "ENDED") return t("assets.warranties.endedOn", { date: formatDate(createdAt, locale) });
  const date = formatDate(endDate, locale);
  return kmLimit === null
    ? t("assets.warranties.until", { date })
    : t("assets.warranties.untilOrKm", { date, km: kmLimit });
}
