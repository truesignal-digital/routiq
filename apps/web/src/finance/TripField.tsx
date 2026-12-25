import { useTranslation } from "react-i18next";
import type { KitFieldProps } from "@/components/form/field.js";
import { ChoiceField } from "@/components/form/fields.js";
import { kitField } from "@/components/form/form-layout.js";
import { useActivities } from "../activities/useActivities.js";
import { formatDate, localizedLabel } from "../lib/format.js";
import { ALL_BRANCHES } from "../shell/branch-context.js";

/** The answer that names no trip: the money still counts, on the vehicle alone. */
export const NO_LISTED_TRIP = "NONE";

/** With the last answer, twelve options: the most a plain list shows without a search. */
const RECENT_TRIPS = 11;

export interface TripFieldProps extends KitFieldProps {
  /** Only this vehicle's trips. Without it, the latest trips of all, each naming its vehicle. */
  assetId?: string | undefined;
  /** A trip chosen among all of them says which vehicle earned the money; undefined for "none". */
  onVehicle?: ((assetId: string | undefined) => void) | undefined;
}

/**
 * The trip that earned the money. The form value is the trip's id or
 * `NO_LISTED_TRIP`; without any trip, or when the list failed to load, it asks
 * nothing.
 */
export const TripField = kitField(function TripField({ name, assetId, onVehicle, ...rest }: TripFieldProps) {
  const { t, i18n } = useTranslation();
  const query = useActivities({
    ...(assetId === undefined ? {} : { assetId, branchId: ALL_BRANCHES }),
    sort: "startedAt:desc",
  });
  const all = query.data?.pages.flatMap((page) => page.items) ?? [];
  const trips = assetId === undefined ? all : all.slice(0, RECENT_TRIPS);
  if (trips.length === 0) return null;
  const options = trips.map((trip) => {
    const route =
      trip.originName && trip.destinationName
        ? t("activities.detail.routeValue", { from: trip.originName, to: trip.destinationName })
        : localizedLabel(trip.activityType);
    const parts = [
      assetId === undefined ? trip.primaryAssetCode : null,
      route,
      trip.startedAt === null ? null : formatDate(trip.startedAt, i18n.language),
    ];
    return { value: trip.id, label: parts.filter((part) => part !== null).join(" · ") };
  });
  const none = { value: NO_LISTED_TRIP, label: t("finance.record.noListedTrip") };
  return (
    <ChoiceField
      name={name}
      {...rest}
      stacked
      placeholder={t("finance.record.chooseTrip")}
      // At the end of a list long enough to search, nobody would find it.
      options={options.length > RECENT_TRIPS ? [none, ...options] : [...options, none]}
      onPick={(tripId) => {
        if (assetId === undefined) onVehicle?.(trips.find((trip) => trip.id === tripId)?.primaryAssetId ?? undefined);
      }}
    />
  );
}, "choice");
