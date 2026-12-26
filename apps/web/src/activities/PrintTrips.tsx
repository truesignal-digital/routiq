import { useTranslation } from "react-i18next";
import type { ActivityListItem } from "@routiq/contracts";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { canReadFinance, entriesScope } from "@/finance/permissions.js";
import { PrintableRecords } from "@/forms/PrintableRecords.js";
import { useFreshRecord } from "@/forms/useFreshRecord.js";
import { contributes, type PrintListProps } from "@/modules/manifest.js";
import { activityQueryOptions, useActivities } from "./useActivities.js";
import { tripPapers } from "./papers.js";

/** The trips of the Forms page, each printed as its sheet. */
export function PrintTrips({ search }: PrintListProps) {
  const { t } = useTranslation();
  const me = useMeContext();
  const slug = useActiveSession()?.workspaceSlug;
  const fresh = useFreshRecord();
  const trips = useActivities(search === undefined ? {} : { search });
  const money = contributes("fields", "trip.money", me?.enabledModules);
  const route = ({ originName, destinationName }: ActivityListItem) =>
    originName === null || destinationName === null
      ? null
      : t("activities.detail.routeValue", { from: originName, to: destinationName });
  return (
    <PrintableRecords
      form="trip-sheet"
      query={trips}
      rowsOf={(page) => page.items}
      describe={(trip) => ({
        id: trip.id,
        name: trip.activityNumber,
        about: [trip.primaryAssetCode, route(trip), trip.driverName].filter(Boolean).join(" · ") || null,
        date: trip.startedAt,
        to: `/activities/${trip.id}`,
        print: async (context) => {
          const [{ tripPaper }, activity] = await Promise.all([
            tripPapers(),
            fresh(activityQueryOptions(slug, trip.id)),
          ]);
          return tripPaper(
            activity,
            {
              entries: money ? activity.financialEntries : null,
              totals: money && canReadFinance(me?.role, me?.enabledModules),
              scope: entriesScope(me?.role),
            },
            context,
          );
        },
      })}
    />
  );
}
