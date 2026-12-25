import type { ActivityDetail, ActivityListItem } from "@routiq/contracts";
import { CalendarClock, Route, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusBadge, type StatusBadgeTone } from "@/components/status-badge.js";

export type TripStatusFacts = Pick<
  ActivityListItem,
  "status" | "completeness" | "completenessCodes" | "startedAt" | "endedAt"
>;

/** Where a trip stands today, for a reader who only knows its dates. */
export type TripStage = "planned" | "cancelled" | "startsLater" | "running" | "toClose" | "closedWithGaps" | "closed";

/**
 * The stored status says whether the trip was closed, not whether it has left:
 * a trip recorded for next week and one that came back yesterday are both OPEN.
 */
export function tripStage(trip: Omit<TripStatusFacts, "completenessCodes">, now: Date = new Date()): TripStage {
  if (trip.status === "PLANNED") return "planned";
  if (trip.status === "CANCELLED") return "cancelled";
  if (trip.status === "CLOSED") {
    return trip.completeness === "COMPLETE_WITH_EXCEPTIONS" ? "closedWithGaps" : "closed";
  }
  if (trip.startedAt !== null && Date.parse(trip.startedAt) > now.getTime()) return "startsLater";
  if (trip.endedAt !== null && Date.parse(trip.endedAt) <= now.getTime()) return "toClose";
  return "running";
}

/**
 * A trip's one state, with one colour, wherever the trip appears (#94, #177).
 * A trip closed with nothing missing is the normal case: plain text, no chip.
 */
export function TripStatusBadge({ trip }: { trip: TripStatusFacts }) {
  const { t } = useTranslation();
  switch (tripStage(trip)) {
    case "running":
      return (
        <StatusBadge tone="info" icon={Route}>
          {t("activities.state.running")}
        </StatusBadge>
      );
    case "toClose":
      return (
        <StatusBadge tone="warning" icon={Route}>
          {t("activities.state.toClose")}
        </StatusBadge>
      );
    case "startsLater":
      return (
        <StatusBadge tone="neutral" icon={CalendarClock}>
          {t("activities.state.startsLater")}
        </StatusBadge>
      );
    case "planned":
      return (
        <StatusBadge tone="neutral" icon={CalendarClock}>
          {t("activities.status.PLANNED")}
        </StatusBadge>
      );
    case "closedWithGaps":
      return (
        <StatusBadge tone="warning" icon={TriangleAlert}>
          {t("activities.state.closedWithGaps", { count: trip.completenessCodes.length })}
        </StatusBadge>
      );
    case "cancelled":
      return <span className="text-muted-foreground">{t("activities.status.CANCELLED")}</span>;
    case "closed":
      return <span className="text-muted-foreground">{t("activities.state.closed")}</span>;
  }
}

/** Row icons stay quiet unless the trip is out now or still has to be closed. */
export function tripIconTone(trip: Omit<TripStatusFacts, "completenessCodes">): StatusBadgeTone {
  const stage = tripStage(trip);
  return stage === "running" ? "info" : stage === "toClose" ? "warning" : "neutral";
}

type LoadState = NonNullable<ActivityDetail["legs"][number]["loadState"]>;

const LOAD_STATE: Record<LoadState, StatusBadgeTone> = {
  LADEN: "success",
  EMPTY: "neutral",
  PARTIAL: "info",
};

export function LegLoadBadge({ state }: { state: LoadState }) {
  const { t } = useTranslation();
  return (
    <StatusBadge tone={LOAD_STATE[state]} icon={null}>
      {t(`activities.record.legs.loadStates.${state}`)}
    </StatusBadge>
  );
}
