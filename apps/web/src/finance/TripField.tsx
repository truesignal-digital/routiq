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
  assetId: string;
}

/**
 * The trip that earned the money, among the vehicle's latest ones. The form
 * value is the trip's id or `NO_LISTED_TRIP`; a vehicle without a trip, or a
 * list that failed to load, asks nothing.
 */
export const TripField = kitField(function TripField({ name, assetId, ...rest }: TripFieldProps) {
  const { t, i18n } = useTranslation();
  const query = useActivities({ assetId, branchId: ALL_BRANCHES, sort: "startedAt:desc" });
  const trips = (query.data?.pages.flatMap((page) => page.items) ?? []).slice(0, RECENT_TRIPS);
  if (trips.length === 0) return null;
  const options = trips.map((trip) => {
    const route =
      trip.originName && trip.destinationName
        ? t("activities.detail.routeValue", { from: trip.originName, to: trip.destinationName })
        : localizedLabel(trip.activityType);
    const day = trip.startedAt === null ? "" : ` · ${formatDate(trip.startedAt, i18n.language)}`;
    return { value: trip.id, label: `${route}${day}` };
  });
  return (
    <ChoiceField
      name={name}
      {...rest}
      stacked
      placeholder={t("finance.record.chooseTrip")}
      options={[...options, { value: NO_LISTED_TRIP, label: t("finance.record.noListedTrip") }]}
    />
  );
}, "choice");
