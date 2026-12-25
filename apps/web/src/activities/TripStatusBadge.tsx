import type { ActivityDetail, ActivityListItem } from "@routiq/contracts";
import type { TFunction } from "i18next";
import { Ban, CalendarClock, CircleCheck, Route, TriangleAlert, type LucideIcon } from "lucide-react";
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

const TRIP_STAGE: Record<TripStage, { tone: StatusBadgeTone; icon: LucideIcon; label: string }> = {
  running: { tone: "info", icon: Route, label: "activities.state.running" },
  toClose: { tone: "warning", icon: Route, label: "activities.state.toClose" },
  startsLater: { tone: "neutral", icon: CalendarClock, label: "activities.state.startsLater" },
  planned: { tone: "neutral", icon: CalendarClock, label: "activities.status.PLANNED" },
  closedWithGaps: { tone: "warning", icon: TriangleAlert, label: "activities.state.closedWithGaps" },
  cancelled: { tone: "neutral", icon: Ban, label: "activities.status.CANCELLED" },
  closed: { tone: "success", icon: CircleCheck, label: "activities.state.closed" },
};

/** A trip's state in words, as its badge reads. */
export function tripStatusText(trip: TripStatusFacts, t: TFunction): string {
  return t(TRIP_STAGE[tripStage(trip)].label, { count: trip.completenessCodes.length });
}

/** A trip's one state, with one colour, wherever the trip appears (#94, #177). */
export function TripStatusBadge({ trip }: { trip: TripStatusFacts }) {
  const { t } = useTranslation();
  const { tone, icon } = TRIP_STAGE[tripStage(trip)];
  return (
    <StatusBadge tone={tone} icon={icon}>
      {tripStatusText(trip, t)}
    </StatusBadge>
  );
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
