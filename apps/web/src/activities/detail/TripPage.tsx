import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CalendarClock, Route, TriangleAlert } from "lucide-react";
import type { ActivityDetail } from "@routiq/contracts";
import { MetricStrip, type MetricTiles } from "@/components/metric-strip.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { ContextBox, ContextRow, Fact, FactsSection } from "@/components/record-page.js";
import { StatusBadge } from "@/components/status-badge.js";
import type { StatusBlockProps } from "@/components/status-block.js";
import { formatDateTime, formatMoney, localizedLabel, profitOrLoss } from "@/lib/format.js";
import { tripStage } from "../TripStatusBadge.js";
import { anyCounted, postedNetMinor, WAITING_LABEL, waitingMinor } from "./ActivityMoney.js";

export const TRIP_TABS = ["overview", "legs", "money", "history"] as const;
export type TripTab = (typeof TRIP_TABS)[number];

type Entry = NonNullable<ActivityDetail["financialEntries"]>[number];
type Reading = ActivityDetail["readings"][number];

const IN_THE_BOOKS: ReadonlySet<Entry["status"]> = new Set(["POSTED", "REVERSED"]);

/** Posted revenue and posted expenses, each as a positive sum; reversals subtract. */
export function postedTotals(entries: readonly Entry[]): { revenue: number; expenses: number; revenueLines: number } {
  let revenue = 0;
  let expenses = 0;
  let revenueLines = 0;
  for (const entry of entries) {
    if (!IN_THE_BOOKS.has(entry.status)) continue;
    if (entry.direction === "REVENUE") {
      revenue += entry.amountMinor;
      revenueLines += 1;
    } else {
      expenses += entry.amountMinor;
    }
  }
  return { revenue, expenses, revenueLines };
}

/**
 * The carriers' meter at departure and at arrival, the readings the
 * completeness check looks for, and the newest one taken along the way until
 * the arrival is read.
 */
export function tripReadings(activity: Pick<ActivityDetail, "segments" | "readings">): {
  start: Reading | undefined;
  end: Reading | undefined;
  onTheWay: Reading | undefined;
} {
  const carriers = activity.segments.filter((segment) => segment.role === "PRIMARY" || segment.role === "SUBSTITUTE");
  const live = activity.readings.filter((reading) => reading.supersededById === null);
  const first = carriers[0];
  const last = carriers[carriers.length - 1];
  const at = (source: Reading["source"], assetId: string | undefined) =>
    live.find((reading) => reading.source === source && reading.assetId === assetId);
  const start = at("ACTIVITY_START", first?.assetId);
  const end = at("ACTIVITY_END", last?.assetId);
  const onTheWay = live
    .filter((reading) => reading !== start)
    .reduce<Reading | undefined>(
      (newest, reading) => (newest === undefined || reading.observedAt > newest.observedAt ? reading : newest),
      undefined,
    );
  return { start, end, onTheWay: end === undefined ? onTheWay : undefined };
}

/**
 * The status block's sentence for a trip not closed yet (still to leave, out
 * now, or back and waiting to be closed), or closed with things missing, which
 * only a reopen can fill. Nothing for a complete trip.
 */
export function useTripStatus(
  activity: ActivityDetail,
  actions: { close: ReactNode; complete: ReactNode },
): Omit<StatusBlockProps, "phoneAction"> | undefined {
  const { t, i18n } = useTranslation();
  const stage = tripStage(activity);

  if (stage === "startsLater") {
    return {
      tone: "neutral",
      icon: CalendarClock,
      lead: t("activities.state.startsLater"),
      follow: t("activities.detail.status.startsLaterFollow", {
        date: formatDateTime(activity.startedAt, i18n.resolvedLanguage),
      }),
    };
  }

  if (stage === "running" || stage === "toClose") {
    return {
      tone: "waiting",
      icon: Route,
      lead: t(`activities.state.${stage}`),
      follow: t(stage === "running" ? "activities.detail.status.openFollow" : "activities.detail.status.toCloseFollow"),
      action: actions.close ?? undefined,
    };
  }

  if (stage === "closedWithGaps") {
    return {
      tone: "waiting",
      icon: TriangleAlert,
      lead: t("activities.detail.status.gaps", { count: activity.completenessCodes.length }),
      follow: t(actions.complete === null ? "activities.detail.status.gapsManager" : "activities.detail.status.gapsFollow"),
      notes: [
        {
          key: "codes",
          icon: TriangleAlert,
          body: (
            <ul className="flex flex-wrap gap-2">
              {activity.completenessCodes.map((code) => (
                <li key={code}>
                  <StatusBadge tone="warning" icon={null} className="h-auto max-w-full whitespace-normal text-start">
                    {t(`warnings.${code}`)}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          ),
        },
      ],
      action: actions.complete ?? undefined,
    };
  }

  return undefined;
}

/**
 * The trip's Overview: four figures, then its facts in the groups of the sheet
 * that recorded it. A fact nobody recorded reads "Not recorded". No "Add":
 * the departure and arrival readings are the sheet's, and what a closed trip
 * misses is added by reopening it (the status block says so).
 */
export function TripOverview({
  activity,
  children,
}: {
  activity: ActivityDetail;
  /** Further sections (planned against actual). */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { start, end, onTheWay } = tripReadings(activity);
  const km = (reading: Reading | undefined) =>
    reading === undefined
      ? null
      : t("activities.detail.readingValue", {
          value: reading.value,
          unit: t(`activities.detail.readings.units.${reading.readingType}`),
        });

  const tiles: MetricTiles = [
    {
      label: t("activities.detail.overview.started"),
      value: activity.startedAt === null ? null : formatDateTime(activity.startedAt, locale),
    },
    {
      label: t("activities.detail.overview.ended"),
      value: activity.endedAt === null ? null : formatDateTime(activity.endedAt, locale),
    },
    {
      label: t("activities.detail.overview.distance"),
      value: activity.distanceKm === null ? null : t("activities.detail.km", { count: activity.distanceKm }),
    },
    {
      label: t("activities.detail.overview.legs"),
      value: String(activity.legCount),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <MetricStrip tiles={tiles} />

      <FactsSection title={t("activities.detail.sections.truckAndCrew")}>
        <Fact
          label={t("activities.detail.truck")}
          value={
            activity.segments.length === 0 ? null : (
              <span className="flex flex-col gap-1">
                {activity.segments.map((segment) => (
                  <span key={segment.id} className="flex flex-wrap items-center gap-2">
                    <Link
                      to="/assets/$assetId"
                      params={{ assetId: segment.assetId }}
                      className="tabular-nums underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground"
                    >
                      {segment.assetCode}
                    </Link>
                    <span className="text-muted-foreground">{t(`activities.roles.${segment.role}`)}</span>
                  </span>
                ))}
              </span>
            )
          }
        />
        <Fact
          label={t("activities.detail.crew")}
          value={
            activity.crew.length === 0 ? null : (
              <span className="flex flex-col gap-1">
                {activity.crew.map((member) => (
                  <span key={member.personId}>
                    {member.displayName}
                    <span className="text-muted-foreground">
                      {" · "}
                      {t(`activities.crewRoles.${member.role}`)}
                    </span>
                  </span>
                ))}
              </span>
            )
          }
        />
        <Fact label={t("activities.detail.startKm")} value={km(start)} />
        {onTheWay !== undefined && (
          <Fact
            label={t("activities.detail.lastKm")}
            value={t("activities.detail.readingOnDay", {
              reading: km(onTheWay),
              date: formatDateTime(onTheWay.observedAt, locale),
            })}
          />
        )}
        <Fact label={t("activities.detail.endKm")} value={km(end)} />
      </FactsSection>

      <FactsSection title={t("activities.detail.sections.job")}>
        <Fact label={t("activities.detail.type")} value={localizedLabel(activity.activityType, locale)} />
        <Fact label={t("activities.detail.customer")} value={activity.customerName} />
        <Fact label={t("activities.detail.clientReferenceLabel")} value={activity.clientReference} />
        <Fact
          label={t("activities.detail.route")}
          value={
            activity.originName === null || activity.destinationName === null
              ? null
              : t("activities.detail.routeValue", { from: activity.originName, to: activity.destinationName })
          }
        />
        <Fact label={t("activities.detail.notes")} value={activity.description} wide />
      </FactsSection>

      {children}
    </div>
  );
}

/**
 * The context column's money box: profit or loss over the posted lines, the
 * revenue and the expenses behind it. A trip with no revenue says so rather
 * than showing a profit nobody earned.
 */
export function TripMoneyBox({ entries, onOpen }: { entries: readonly Entry[]; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const result = profitOrLoss(postedNetMinor(entries), { locale });
  const { revenue, expenses, revenueLines } = postedTotals(entries);
  const counted = anyCounted(entries);
  const waiting = waitingMinor(entries);
  const money = (minor: number) => formatMoney(minor, { locale });

  return (
    <ContextBox
      title={t("activities.detail.tabs.money")}
      action={
        <button
          type="button"
          onClick={onOpen}
          className="relative text-sm font-medium text-primary underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline"
        >
          {t("record.openTab")}
        </button>
      }
    >
      <dl>
        <ContextRow
          strong={counted}
          label={result.label}
          value={counted ? result.amount : t("activities.detail.moneySummary.nothingCounted")}
        />
        {counted && (
          <>
            <ContextRow
              label={t("activities.detail.moneyBox.revenue")}
              value={revenueLines === 0 ? <NotRecorded /> : money(revenue)}
            />
            <ContextRow label={t("activities.detail.moneyBox.expenses")} value={money(expenses)} />
          </>
        )}
        {(["revenue", "expenses"] as const).map((side) =>
          waiting[side] === 0 ? null : (
            <ContextRow key={side} label={t(WAITING_LABEL[side])} value={money(waiting[side])} />
          ),
        )}
      </dl>
      {counted && waiting.revenue + waiting.expenses > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">{t("activities.detail.moneySummary.postedOnly")}</p>
      )}
    </ContextBox>
  );
}
