import { Link } from "@tanstack/react-router";
import type { AssetOverview, AssetSummary, ComingUpResponse, FinanceOverviewResponse, FleetUsageResponse } from "@routiq/contracts";
import { FLEET_BOARD_DAYS, MONEY_OVERVIEW_READER_ROLES, type Role } from "@routiq/contracts";
import { CalendarClock, CalendarX } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { MetricStrip, metricTiles, type MetricTile } from "@/components/metric-strip.js";
import { FleetBoard } from "@/components/overview/fleet-board.js";
import { InfoButton } from "@/components/info-button.js";
import { ProfitBars } from "@/components/overview/profit-bars.js";
import { ToDoList, type ToDoItem } from "@/components/overview/to-do-list.js";
import { ErrorState } from "@/components/page";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TraceLink } from "@/finance/money-trace/TraceLink.js";
import { formatDate, formatDateRange, formatMoney, formatPercent, localizedLabel, profitOrLoss } from "@/lib/format.js";
import { contributes } from "@/modules/manifest.js";
import {
  FLEET_DOCUMENT_WINDOW_DAYS,
  fleetDocumentLink,
  fleetDocumentRows,
  fleetDocumentsTruncated,
  type FleetDocumentRow,
} from "@/overview/fleet-documents.js";
import { useComingUp, useTodo } from "@/overview/useFleetAttention.js";
import { onTheRoadShare, PAGE_USAGE_RANGE, pointsChange, useFleetUsage } from "@/overview/useFleetUsage.js";
import { useMoneyOverview } from "@/overview/useMoneyOverview.js";
import { canReadFleetDocuments } from "./trucksTabs.js";
import { useAssetOverview } from "./useAssetOverview.js";
import { useAssetSummary } from "./useAssetSummary.js";

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * role-config: profit by truck for the roles that read profit. The Money
 * Overview's read answers the cashier too, without any profit in it; the
 * chart then has nothing to draw and is left out.
 */
function readsMoneyOverview(role: Role | undefined, enabledModules: readonly string[] | undefined): boolean {
  return (
    (enabledModules?.includes("FINANCE") ?? false) &&
    role !== undefined &&
    (MONEY_OVERVIEW_READER_ROLES as readonly Role[]).includes(role)
  );
}

/**
 * Trucks › Overview (#665, dashboards.html#trucks): can the fleet work, and
 * what does each truck earn? Every tile opens a tab already filtered.
 */
export function TrucksOverview() {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const overviewQuery = useAssetOverview();
  // Today's Attention tile moved here from the list (#665).
  const summaryQuery = useAssetSummary();
  const documentsShown = canReadFleetDocuments(me?.role, me?.enabledModules);
  const comingUpQuery = useComingUp(FLEET_DOCUMENT_WINDOW_DAYS, documentsShown);
  const todoQuery = useTodo(documentsShown);
  const moneyShown = readsMoneyOverview(me?.role, me?.enabledModules);
  const moneyQuery = useMoneyOverview("THIS_MONTH", moneyShown);
  // Km and daily status are every vehicle reader's (#668); the money in it is left to the server.
  const usageQuery = useFleetUsage(PAGE_USAGE_RANGE);
  const groundingCounted = contributes("fields", "assets.attentionGrounding", me?.enabledModules);
  const vehicles = moneyQuery.data?.vehicles ?? null;
  const documentRows = fleetDocumentRows(todoQuery.data, comingUpQuery.data);

  const tiles = metricTiles(
    overviewTiles({
      overview: overviewQuery.data,
      summary: summaryQuery.data,
      comingUp: documentsShown ? comingUpQuery.data : null,
      documents: todoQuery.data === undefined || comingUpQuery.data === undefined ? undefined : documentRows,
      usage: usageQuery.data,
      groundingCounted,
      t,
      language: i18n.resolvedLanguage,
    }),
  );

  return (
    <div data-slot="trucks-overview" className="flex flex-col gap-5">
      {overviewQuery.isError && (
        <ErrorState
          message={t("assets.overview.loadFailed")}
          retryLabel={t("assets.retry")}
          onRetry={() => void overviewQuery.refetch()}
        />
      )}
      {tiles !== undefined && (
        <MetricStrip
          tiles={tiles}
          isPending={overviewQuery.isPending || summaryQuery.isPending}
          isError={overviewQuery.isError || summaryQuery.isError}
        />
      )}
      {usageQuery.data !== undefined && (
        <div className="-mt-2 flex flex-col gap-1 empty:hidden">
          <ForgottenTrips usage={usageQuery.data} />
          <CostPerKm usage={usageQuery.data} />
          <KmCoverage usage={usageQuery.data} />
        </div>
      )}

      <FleetBoardCard usage={usageQuery.data} isPending={usageQuery.isPending} isError={usageQuery.isError} onRetry={() => void usageQuery.refetch()} />

      {(moneyShown || documentsShown) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {documentsShown && (
            // On a phone people act first: what is due comes before the chart.
            <Card className="order-first lg:order-last">
              <CardHeader>
                <CardTitle className="flex items-center gap-1">
                  {t("assets.overview.due.title")}
                  <InfoButton className="ms-0">
                    <DueInfo comingUp={comingUpQuery.data} />
                  </InfoButton>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {comingUpQuery.isPending || todoQuery.isPending ? (
                  <Skeleton className="h-24 w-full" />
                ) : comingUpQuery.isError || todoQuery.isError ? (
                  <p className="text-sm text-muted-foreground">{t("assets.overview.due.loadFailed")}</p>
                ) : (
                  <ToDoList
                    items={documentRows.map((row) => documentItem(row, t, i18n.resolvedLanguage))}
                    empty={t("assets.overview.due.empty", { days: FLEET_DOCUMENT_WINDOW_DAYS })}
                  />
                )}
                <DueFootnote
                  truncated={fleetDocumentsTruncated(todoQuery.data, comingUpQuery.data)}
                  rows={documentRows.length}
                />
              </CardContent>
            </Card>
          )}
          {moneyShown && (moneyQuery.isPending || vehicles !== null) && (
            <ProfitByTruckCard overview={moneyQuery.data} isPending={moneyQuery.isPending} />
          )}
        </div>
      )}
    </div>
  );
}

export function overviewTiles({
  overview,
  summary,
  comingUp,
  documents,
  usage,
  groundingCounted,
  t,
  language,
}: {
  overview: AssetOverview | undefined;
  summary: AssetSummary | undefined;
  /** Null when this viewer gets no Documents tab. */
  comingUp: ComingUpResponse | undefined | null;
  /** The rows the documents card lists (expired, then due), undefined while either read loads. */
  documents?: FleetDocumentRow[] | undefined;
  /** The km and daily-status read; its board days give "on the road". */
  usage?: FleetUsageResponse | undefined;
  groundingCounted: boolean;
  t: Translate;
  language: string | undefined;
}): MetricTile[] {
  const list = (availability: "CAN_DRIVE" | "GROUNDED" | "IDLE") => ({
    to: "/assets/list",
    search: { availability },
  });
  // Neither able to drive nor off the road: registered, not in service yet or any more.
  const notInService =
    overview === undefined ? 0 : Math.max(0, overview.total - overview.canDrive - (overview.grounded?.count ?? 0));
  const tiles: MetricTile[] = [
    {
      id: "can-drive",
      label: t("assets.overview.tiles.canDrive"),
      value: overview === undefined ? null : String(overview.canDrive),
      ...(overview === undefined ? {} : { hint: t("assets.overview.tiles.canDriveOf", { total: overview.total, notInService }) }),
      info: t(groundingCounted ? "assets.overview.tiles.canDriveInfo" : "assets.overview.tiles.canDriveInfoNoGrounding"),
      link: list("CAN_DRIVE"),
    },
  ];
  // A module that is off counts nothing: its tile goes, it never reads zero.
  if (overview === undefined || overview.grounded !== null) {
    const grounded = overview?.grounded ?? null;
    tiles.push({
      id: "grounded",
      label: t("assets.overview.tiles.grounded"),
      value: grounded === null ? null : String(grounded.count),
      tone: (grounded?.count ?? 0) > 0 ? "warning" : "neutral",
      ...(grounded === null
        ? {}
        : {
            hint:
              grounded.first === null
                ? t("assets.overview.tiles.groundedNone")
                : t("assets.overview.tiles.groundedFirst", {
                    code: grounded.first.assetCode,
                    date: formatDate(grounded.first.since, language),
                  }),
          }),
      link: list("GROUNDED"),
    });
  }
  // Trips off: no day can be on the road, so the tile goes rather than reading 0 %.
  if (usage === undefined || usage.trips !== null) tiles.push(onTheRoadTile(usage, t, language));
  if (comingUp !== null) {
    // The same rows as the card under it: expired papers count too.
    const first = documents?.[0];
    tiles.push({
      id: "documents-due",
      label: t("assets.overview.tiles.papersToRenew"),
      info: t("assets.overview.due.window", { days: FLEET_DOCUMENT_WINDOW_DAYS }),
      value: documents === undefined ? null : String(documents.length),
      ...(documents === undefined
        ? {}
        : {
            hint:
              first === undefined
                ? t("assets.overview.tiles.documentsDueNone")
                : t("assets.overview.tiles.documentsDueFirst", {
                    code: first.asset?.assetCode ?? "",
                    date: formatDate(first.expiresAt, language),
                  }),
          }),
      link: { to: "/assets/documents" },
    });
  }
  if (overview === undefined || overview.idle !== null) {
    const idle = overview?.idle ?? null;
    tiles.push({
      id: "idle",
      label: t("assets.overview.tiles.idle", { days: idle?.days ?? 5 }),
      value: idle === null ? null : String(idle.count),
      ...(idle === null
        ? {}
        : {
            hint:
              idle.first === null
                ? t("assets.overview.tiles.idleNone")
                : idle.first.lastTripAt === null
                  ? t("assets.overview.tiles.idleNever", { code: idle.first.assetCode })
                  : t("assets.overview.tiles.idleFirst", {
                      code: idle.first.assetCode,
                      date: formatDate(idle.first.lastTripAt, language),
                    }),
          }),
      link: list("IDLE"),
    });
  }
  // Five tiles at most (dashboards.html#trucks): Attention keeps its place only while there is room.
  if (tiles.length < 5) {
    tiles.push({
      id: "attention",
      label: t("assets.metrics.attention"),
      value: summary === undefined ? null : String(summary.attention),
      tone: (summary?.attention ?? 0) > 0 ? "warning" : "neutral",
      hint: t(groundingCounted ? "assets.metrics.attentionHint" : "assets.metrics.attentionHintNoGrounding"),
      link: { to: "/assets/list", search: { status: "ATTENTION" } },
    });
  }
  return tiles;
}

/**
 * Days on a trip ÷ days recorded over the board's 30 days, against the 30
 * before. Days nobody could record are left out of both, and the (i) says how
 * many; with none recorded the share is not recorded, never 0 %.
 */
function onTheRoadTile(usage: FleetUsageResponse | undefined, t: Translate, language: string | undefined): MetricTile {
  const days = FLEET_BOARD_DAYS;
  const tile: MetricTile = {
    id: "on-the-road",
    label: t("assets.overview.tiles.onTheRoad", { days }),
    value: null,
    info: t("assets.overview.tiles.onTheRoadInfo", { days, missing: usage?.onTheRoad.last.notRecordedDays ?? 0 }),
  };
  if (usage === undefined) return tile;
  const { last, previous } = usage.onTheRoad;
  const share = onTheRoadShare(last);
  const change = pointsChange(share, onTheRoadShare(previous));
  const hint =
    change === null
      ? undefined
      : change.kind === "same"
        ? t("assets.overview.tiles.onTheRoadSame", { days })
        : change.arrow === "▲"
          ? t("assets.overview.tiles.onTheRoadMore", { days })
          : t("assets.overview.tiles.onTheRoadLess", { days });
  return {
    ...tile,
    value: share === null ? null : formatPercent(share, language),
    ...(hint === undefined ? {} : { hint }),
  };
}

/** A trip nobody ended would count as days on the road for ever: say which one, and offer to finish it. */
function ForgottenTrips({ usage }: { usage: FleetUsageResponse }) {
  const { t, i18n } = useTranslation();
  const { count, first } = usage.forgottenTrips;
  if (first === null) return null;
  return (
    <p data-slot="forgotten-trips" className="text-sm">
      {t("assets.overview.forgotten.text", {
        code: first.assetCode,
        date: formatDate(first.since, i18n.resolvedLanguage),
        others: count - 1,
      })}{" "}
      {first.activityId !== null && (
        <Link
          to="/activities/$activityId"
          params={{ activityId: first.activityId }}
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 md:min-h-0"
        >
          {t("assets.overview.forgotten.open")}
        </Link>
      )}
    </p>
  );
}

/** The server sends money only to the roles that read it, and no figure until a truck has both km and expenses. */
function CostPerKm({ usage }: { usage: FleetUsageResponse }) {
  const { t } = useTranslation();
  if (usage.money === null || usage.money.period.costPerKmMinor === null) return null;
  const { currency, period } = usage.money;
  return (
    <p data-slot="cost-per-km" className="flex items-center text-sm tabular-nums">
      {t("assets.overview.km.cost", {
        amount: formatMoney(period.costPerKmMinor ?? 0, { currency }),
        spent: formatMoney(period.expenseMinor, { currency }),
        km: period.km,
      })}
      <InfoButton className="ms-0">
        {t("assets.overview.km.costInfo", { count: period.vehicles })}
      </InfoButton>
    </p>
  );
}

/** Said only when some km are unknown: every per-km figure leaves those out. */
function KmCoverage({ usage }: { usage: FleetUsageResponse }) {
  const { t } = useTranslation();
  if (usage.km === null) return null;
  const { vehicles, knownVehicles } = usage.km.period;
  if (vehicles === 0) return null;
  const tripsWithoutKm = usage.vehicles.reduce((sum, vehicle) => sum + (vehicle.period?.tripsWithoutKm ?? 0), 0);
  // A reading below the one before it leaves the vehicle's km unknown (#755): say so, never count it.
  const decreased = usage.vehicles.filter((vehicle) => vehicle.period?.readingDecreased === true).length;
  if (knownVehicles === vehicles && decreased === 0) return null;
  return (
    <p data-slot="km-coverage" className="text-xs text-muted-foreground">
      {knownVehicles < vehicles &&
        (usage.trips === null
          ? // Trips off: only readings can give km (#755), so no trip is "missing".
            t("overview.usage.kmKnown", { known: knownVehicles, total: vehicles })
          : t("assets.overview.km.some", { known: knownVehicles, total: vehicles, missing: tripsWithoutKm }))}
      {/* Its own line: a reading went down, so those km are not counted (#755). */}
      {decreased > 0 && (
        <span className="block">{t("finance.overview.fuel.notCounted.kmUnknown", { count: decreased })}</span>
      )}
    </p>
  );
}

/** The board's explanation names what the statuses come from, and what an off module leaves unrecorded. */
function boardBasis(usage: FleetUsageResponse): string {
  const trips = usage.trips !== null;
  const maintenance = usage.offRoadByMonth !== null;
  if (trips && maintenance) return "assets.overview.board.basis.all";
  if (trips) return "assets.overview.board.basis.noMaintenance";
  if (maintenance) return "assets.overview.board.basis.noTrips";
  return "assets.overview.board.basis.none";
}

function FleetBoardCard({
  usage,
  isPending,
  isError,
  onRetry,
}: {
  usage: FleetUsageResponse | undefined;
  isPending: boolean;
  isError: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card data-slot="fleet-board-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          {t("assets.overview.board.title")}
          {usage !== undefined && <InfoButton className="ms-0">{t(boardBasis(usage))}</InfoButton>}
        </CardTitle>
        <CardDescription>{t("assets.overview.lastDays", { days: FLEET_BOARD_DAYS })}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {isError ? (
          <ErrorState message={t("assets.overview.board.loadFailed")} retryLabel={t("assets.retry")} onRetry={onRetry} />
        ) : isPending || usage === undefined ? (
          <Skeleton className="h-48 w-full" />
        ) : usage.vehicles.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">{t("assets.overview.board.empty")}</p>
        ) : (
          <FleetBoard
            days={usage.boardDays}
            rows={usage.vehicles.map((vehicle) => ({
              key: vehicle.assetId,
              label: vehicle.assetCode,
              to: `/assets/${vehicle.assetId}`,
              days: vehicle.days,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

function documentItem(row: FleetDocumentRow, t: Translate, language: string | undefined): ToDoItem {
  const type = localizedLabel({ labelFr: row.typeLabelFr, labelEn: row.typeLabelEn }, language);
  const date = formatDate(row.expiresAt, language);
  const link = fleetDocumentLink(row);
  return {
    key: row.key,
    icon:
      row.state === "EXPIRED" ? (
        <CalendarX className="size-4 text-destructive" aria-hidden />
      ) : (
        <CalendarClock className="size-4" aria-hidden />
      ),
    title: t("assets.overview.due.rowTitle", { code: row.asset?.assetCode ?? "", type }),
    detail:
      row.state === "EXPIRED"
        ? t("assets.overview.due.expired", { date, days: Math.abs(row.daysLeft ?? 0) })
        : t("assets.overview.due.dueIn", { date, days: row.daysLeft ?? 0 }),
    action: {
      label: t("documents.renew"),
      to: link?.to ?? "/assets/documents",
      ...(link?.search === undefined ? {} : { search: link.search }),
    },
  };
}

/** Which papers the card counts, and what it cannot count yet. */
function DueInfo({ comingUp }: { comingUp: ComingUpResponse | undefined }) {
  const { t } = useTranslation();
  const serviceNotCounted = comingUp?.notCounted.includes("SERVICE_DUE_BY_KM") ?? false;
  return (
    <div className="flex flex-col gap-2">
      <p>{t("assets.overview.due.window", { days: FLEET_DOCUMENT_WINDOW_DAYS })}</p>
      {serviceNotCounted && <p data-slot="service-not-counted">{t("assets.overview.due.serviceNotCounted")}</p>}
    </div>
  );
}

/** Says when the list is cut short, and opens every row. */
function DueFootnote({ truncated, rows }: { truncated: boolean; rows: number }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      {truncated && <p>{t("assets.overview.due.truncated")}</p>}
      {rows > 0 && (
        <Link to="/assets/documents" className="self-end text-sm font-medium text-foreground underline-offset-4 hover:underline">
          {t("assets.overview.due.openAll")}
        </Link>
      )}
    </div>
  );
}

function ProfitByTruckCard({ overview, isPending }: { overview: FinanceOverviewResponse | undefined; isPending: boolean }) {
  const { t, i18n } = useTranslation();
  // "Profit 0" for a trailer or a parked truck reads as a result, and beside losses as the best one.
  const vehicles = (overview?.vehicles ?? []).filter(
    (vehicle) => vehicle.revenueMinor !== 0 || vehicle.expenseMinor !== 0 || (vehicle.tripsClosed ?? 0) > 0,
  );
  const currency = overview?.currency ?? "XAF";
  const period =
    overview === undefined
      ? undefined
      : formatDateRange(overview.period.from, overview.period.to, i18n.resolvedLanguage, { unit: "days" });
  return (
    <Card data-slot="profit-by-truck">
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          {t("assets.overview.profit.title")}
          <InfoButton className="ms-0">{t("assets.overview.profit.basis")}</InfoButton>
        </CardTitle>
        {period !== undefined && <CardDescription>{period}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : vehicles.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">{t("assets.overview.profit.empty")}</p>
        ) : (
          <ProfitBars
            rows={vehicles.map((vehicle) => ({
              key: vehicle.assetId,
              label: vehicle.assetCode,
              value: vehicle.profitMinor,
              ...(vehicle.tripsClosed === null
                ? {}
                : {
                    detail:
                      vehicle.distanceKm === null
                        ? t("assets.overview.profit.trips", { count: vehicle.tripsClosed })
                        : vehicle.tripsClosed === 0
                          ? t("assets.overview.profit.kmFromReadings", { km: vehicle.distanceKm })
                          : t("assets.overview.profit.tripsKm", { count: vehicle.tripsClosed, km: vehicle.distanceKm }),
                  }),
            }))}
            format={(value) => profitOrLoss(value, { currency }).text}
            moreLabel={(count) => t("assets.overview.profit.more", { count })}
            openRow={
              overview &&
              ((row, line) => (
                <TraceLink
                  name={row.label}
                  figure={{ of: "PROFIT", assetId: row.key, from: overview.period.from, to: overview.period.to }}
                >
                  {line}
                </TraceLink>
              ))
            }
          />
        )}
        <Link to="/profit-by-vehicle" className="self-end text-sm font-medium text-foreground underline-offset-4 hover:underline">
          {t("assets.overview.profit.seeAll")}
        </Link>
      </CardContent>
    </Card>
  );
}
