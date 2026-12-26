import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { TripStatusBadge } from "@/activities/TripStatusBadge.js";
import { useActivities } from "@/activities/useActivities.js";
import { ErrorState } from "@/components/page";
import { formatDayMonth } from "@/lib/format.js";
import { MONEY_ROWS } from "./MoneyRow.js";
import { CARD_LINK, MoneyCard } from "./money-page.js";

const SHOWN = 5;

/** The driver's own trips, newest first: the read returns them no others. */
export function MyTripsCard() {
  const { t, i18n } = useTranslation();
  const query = useActivities();
  const trips = query.data?.pages[0]?.items ?? [];
  return (
    <MoneyCard
      slot="my-trips"
      title={t("dashboard.mine.trips")}
      ready={query.data !== undefined || query.isError}
      action={
        trips.length > SHOWN ? (
          <Link to="/activities" className={CARD_LINK}>
            {t("dashboard.seeAll")}
          </Link>
        ) : null
      }
    >
      {query.isError ? (
        <ErrorState
          message={t("dashboard.mine.tripsFailed")}
          retryLabel={t("home.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : trips.length === 0 ? (
        <p className="text-muted-foreground">{t("dashboard.mine.noTrips")}</p>
      ) : (
        <ul className={MONEY_ROWS}>
          {trips.slice(0, SHOWN).map((trip) => (
            <li key={trip.id}>
              <Link
                to="/activities/$activityId"
                params={{ activityId: trip.id }}
                className="flex min-h-11 flex-col items-start justify-center gap-1 py-2 hover:bg-muted/50 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <span className="flex w-full min-w-0 flex-col sm:w-auto">
                  <span className="truncate">
                    {[trip.originName, trip.destinationName].filter(Boolean).join(" → ") || trip.activityNumber}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {[formatDayMonth(trip.startedAt, i18n.resolvedLanguage, { month: "short" }), trip.primaryAssetCode]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <TripStatusBadge trip={trip} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </MoneyCard>
  );
}
