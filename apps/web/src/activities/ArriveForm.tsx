import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Route } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ActivityListItem } from "@routiq/contracts";
import { FormDialogHeader, FormHostStep, PinnedField } from "@/components/command-form.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page.js";
import { Button } from "@/components/ui/button";
import { formatDateTime, localizedLabel } from "@/lib/format.js";
import { ActionRow, ActionRows } from "../action/ActionRow.js";
import { useMeContext } from "../auth/me.js";
import type { ActionFormProps } from "../modules/manifest.js";
import { CloseTripForm } from "./CloseTripForm.js";
import { canCloseActivity } from "./permissions.js";
import { useActivities, useActivity } from "./useActivities.js";

const RECORD_PAGE = "/activities/record";

type Trip = Pick<
  ActivityListItem,
  "activityType" | "originName" | "destinationName" | "primaryAssetCode" | "driverName" | "startedAt"
>;

/** Which truck, and where it went: what tells one trip on the road from the next. */
function tripWords(trip: Trip, t: TFunction, locale: string): { title: string; left: string } {
  const route =
    trip.originName === null || trip.destinationName === null
      ? localizedLabel(trip.activityType, locale)
      : t("activities.detail.routeValue", { from: trip.originName, to: trip.destinationName });
  return {
    title: [trip.primaryAssetCode, route].filter((part) => part !== null).join(" · "),
    left: [t("action.arrivals.left", { date: formatDateTime(trip.startedAt, locale) }), trip.driverName]
      .filter((part) => part !== null)
      .join(" · "),
  };
}

/**
 * "A truck arrived": which trip, then its arrival in the same dialog. With one
 * trip on the road there is nothing to choose. A trip nobody recorded leaving
 * has nothing to close, so it goes to the page that records a whole trip.
 */
export function ArriveForm({ surface, onDone, onDismiss }: ActionFormProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string>();
  const [listed, setListed] = useState(false);
  const trips = useActivities({ status: "OPEN" });
  const items = trips.data?.pages.flatMap((page) => page.items) ?? [];
  const only = !listed && items.length === 1 && !trips.hasNextPage ? items[0]?.id : undefined;
  const activityId = picked ?? only;

  if (activityId !== undefined) {
    return (
      <FormHostStep
        back={{
          label: t("action.arrivals.back"),
          onBack: () => {
            setPicked(undefined);
            setListed(true);
          },
        }}
      >
        <Arrival activityId={activityId} surface={surface} onDone={onDone} onDismiss={onDismiss} />
      </FormHostStep>
    );
  }

  return (
    <>
      <FormDialogHeader title={t("action.arrivals.title")} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {trips.isPending ? (
          <div className="p-4">
            <LoadingState label={t("action.opening")} />
          </div>
        ) : trips.isError ? (
          <div className="p-4">
            <ErrorState
              message={t("action.arrivals.failed")}
              retryLabel={t("shell.retry")}
              onRetry={() => void trips.refetch()}
            />
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<Route />}
              message={t("action.arrivals.none")}
              action={{
                label: t("action.arrivals.whole"),
                onClick: () => {
                  onDismiss();
                  void navigate({ to: RECORD_PAGE });
                },
              }}
            />
          </div>
        ) : (
          <ActionRows label={t("action.arrivals.title")} className="py-1">
            {items.map((trip) => {
              const { title, left } = tripWords(trip, t, i18n.language);
              return (
                <ActionRow key={trip.id} onChoose={() => setPicked(trip.id)}>
                  <span className="block font-medium">{title}</span>
                  <span className="block text-sm text-muted-foreground">{left}</span>
                </ActionRow>
              );
            })}
            {!trips.hasNextPage && (
              <ActionRow to={RECORD_PAGE} onChoose={onDismiss}>
                <span className="block font-medium">{t("action.arrivals.notListed")}</span>
                <span className="block text-sm text-muted-foreground">{t("action.arrivals.notListedHint")}</span>
              </ActionRow>
            )}
          </ActionRows>
        )}
        {trips.hasNextPage && (
          <div className="px-4 pb-4">
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={trips.isFetchingNextPage}
              onClick={() => void trips.fetchNextPage()}
            >
              {t("action.arrivals.more")}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

/** The chosen trip, read whole: the list does not say who recorded it, nor what is already noted on it. */
function Arrival({ activityId, surface, onDone, onDismiss }: ActionFormProps & { activityId: string }) {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const { data: activity, isError, refetch } = useActivity(activityId);

  if (activity !== undefined && canCloseActivity(me, me?.enabledModules, activity)) {
    const { title, left } = tripWords(activity, t, i18n.language);
    return (
      <CloseTripForm
        activity={activity}
        arriving
        pinned={<PinnedField label={t("action.arrivals.trip")}>{`${title}\n${left}`}</PinnedField>}
        surface={surface}
        onDone={onDone}
        onDismiss={onDismiss}
      />
    );
  }
  return (
    <>
      <FormDialogHeader title={t("action.arrivals.title")} />
      <div className="p-4">
        {isError ? (
          <ErrorState
            message={t("action.arrivals.tripFailed")}
            retryLabel={t("shell.retry")}
            onRetry={() => void refetch()}
          />
        ) : activity === undefined ? (
          <LoadingState label={t("action.opening")} />
        ) : (
          <p className="text-sm">{t("action.arrivals.officeCloses")}</p>
        )}
      </div>
    </>
  );
}
