import { Link } from "@tanstack/react-router";
import type { FleetUsageResponse, MaintenanceSummary } from "@routiq/contracts";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MetricStrip, metricTiles, moneyMetric, type MetricTile } from "@/components/metric-strip.js";
import { FormDialog, FormDialogHeader } from "@/components/command-form.js";
import { MonthColumns } from "@/components/overview/month-columns.js";
import { TO_DO_LIMIT, ToDoList } from "@/components/overview/to-do-list.js";
import { ErrorState } from "@/components/page";
import { useMeContext } from "@/auth/me.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { todoItem } from "@/dashboard/attention-words.js";
import { useTodo } from "@/dashboard/useFleetAttention.js";
import { MyBalanceCard } from "@/finance/payments/MyBalanceCard.js";
import { formatCount, formatDate, formatMonth, startOfSentence } from "@/lib/format.js";
import { PAGE_USAGE_RANGE, useFleetUsage } from "@/overview/useFleetUsage.js";
import { roleLanding } from "@/shell/landing.js";
import type { MaintenanceDialog } from "./MaintenanceDialogs.js";
import { useIsMobile } from "@/hooks/use-mobile.js";
import { RepairInbox } from "./RepairInbox.js";
import { useMaintenanceSummary } from "./useMaintenance.js";

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * Maintenance › Overview (#885, #665): the inbox, then what is off the road,
 * for how long and at what cost. Repair cost comes from work orders
 * only, and only for the roles allowed to read it; nothing here is revenue or
 * profit, so a technician sees all of it.
 */
export function MaintenanceOverview({ onAction }: { onAction: (dialog: MaintenanceDialog) => void }) {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const summaryQuery = useMaintenanceSummary();
  const usageQuery = useFleetUsage(PAGE_USAGE_RANGE);
  const summary = summaryQuery.data;
  const language = i18n.resolvedLanguage;
  const tiles = metricTiles(maintenanceTiles(summary, t, language));
  // Whoever lands here starts the day here: the work first, the figures after it.
  const firstPage = roleLanding(me?.role, me?.enabledModules) === "/maintenance";
  // On a phone the figures would push the first thing to do off the screen.
  const workFirst = useIsMobile() || firstPage;
  const figures = (
    <>
      {summaryQuery.isError && (
        <ErrorState
          message={t("maintenance.overview.loadFailed")}
          retryLabel={t("maintenance.retry")}
          onRetry={() => void summaryQuery.refetch()}
        />
      )}
      {tiles !== undefined && (
        <MetricStrip tiles={tiles} isPending={summaryQuery.isPending} isError={summaryQuery.isError} />
      )}
    </>
  );

  return (
    <div data-slot="maintenance-overview" className="flex flex-col gap-6">
      {!workFirst && figures}
      {firstPage && <MyBalanceCard />}
      <RepairInbox onAction={onAction} />
      {firstPage && <OtherWork />}
      {workFirst && figures}
      {/* Maintenance off: no day is counted off the road, so the chart goes. */}
      {(usageQuery.isPending || usageQuery.isError || usageQuery.data?.offRoadByMonth != null) && (
        <OffRoadCard usage={usageQuery.data} isError={usageQuery.isError} onRetry={() => void usageQuery.refetch()} />
      )}
    </div>
  );
}

/**
 * What else waits for whoever has no other first page: deliveries, transfers,
 * documents. The same rows as everyone's To do, less those the inbox holds;
 * nothing waiting, nothing shown.
 */
function OtherWork() {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const todo = useTodo(true, "besides-inbox");
  const rows = todo.data?.rows ?? [];
  if (!todo.isError && rows.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("maintenance.overview.todo.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        {todo.isError ? (
          <ErrorState
            message={t("dashboard.todo.loadFailed")}
            retryLabel={t("maintenance.retry")}
            onRetry={() => void todo.refetch()}
          />
        ) : (
          <>
            <ToDoList
              items={rows.map((row) => todoItem(row, t, i18n.resolvedLanguage))}
              empty={null}
              limit={all ? rows.length : TO_DO_LIMIT}
              actionBelowOnPhone
            />
            {!all && rows.length > TO_DO_LIMIT && (
              <Button variant="link" size="desktop-sm" className="px-0" onClick={() => setAll(true)}>
                {t("dashboard.todo.seeAll", { count: rows.length })}
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function shortMonth(periodCode: string, language: string | undefined, month: "short" | "long"): string {
  return formatMonth(periodCode, language, { month, year: false });
}

/**
 * Are repairs keeping vehicles off the road longer? (dashboards.html#maintenance):
 * vehicle-days off the road, one column per month, the
 * current month partial and labelled so. No money in it: a technician sees it.
 */
function OffRoadCard({
  usage,
  isError,
  onRetry,
}: {
  usage: FleetUsageResponse | undefined;
  isError: boolean;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const months = usage?.offRoadByMonth ?? null;
  const partial = months?.find((month) => month.partial);
  // Twelve zeros read as a broken chart: one sentence says it.
  const quiet = months?.every((month) => month.days === 0) ?? false;
  const [opened, setOpened] = useState<string | null>(null);
  const openedMonth = months?.find((month) => month.periodCode === opened);
  return (
    <Card data-slot="days-off-road">
      <CardHeader>
        <CardTitle>{t("maintenance.overview.offRoad.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {isError ? (
          <ErrorState message={t("maintenance.overview.offRoad.loadFailed")} retryLabel={t("maintenance.retry")} onRetry={onRetry} />
        ) : months === null ? (
          <Skeleton className="h-40 w-full" />
        ) : quiet ? (
          <p className="text-sm">{t("maintenance.overview.offRoad.none", { count: months.length })}</p>
        ) : (
          <MonthColumns
            monthHeader={t("maintenance.overview.offRoad.monthHeader")}
            valueHeader={t("maintenance.overview.offRoad.valueHeader")}
            onOpen={(column) => setOpened(column.key)}
            columns={months.map((month) => {
              const name = shortMonth(month.periodCode, language, "long");
              const values = { month: name, days: month.days };
              return {
                key: month.periodCode,
                label: shortMonth(month.periodCode, language, "short"),
                month: month.partial ? t("maintenance.overview.offRoad.monthPartial", { month: name }) : name,
                value: month.days,
                valueText: formatCount(month.days, language),
                description: t(month.partial ? "maintenance.overview.offRoad.columnPartial" : "maintenance.overview.offRoad.column", values),
                partial: month.partial,
              };
            })}
          />
        )}
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted-foreground">
          {!quiet && partial !== undefined && usage !== undefined && (
            <span>
              {t("maintenance.overview.offRoad.partial", {
                month: shortMonth(partial.periodCode, language, "long"),
                days: Number(usage.businessDate.slice(8, 10)),
              })}
            </span>
          )}
          <Link to="/maintenance/work-orders" className="ms-auto text-sm font-medium text-foreground underline-offset-4 hover:underline">
            {t("maintenance.overview.offRoad.open")}
          </Link>
        </div>
        {usage !== undefined && openedMonth !== undefined && (
          <OffRoadMonth usage={usage} month={openedMonth} onClose={() => setOpened(null)} />
        )}
      </CardContent>
    </Card>
  );
}

/** Which vehicles a month's days belong to; a row opens that vehicle's repairs. */
function OffRoadMonth({
  usage,
  month,
  onClose,
}: {
  usage: FleetUsageResponse;
  month: NonNullable<FleetUsageResponse["offRoadByMonth"]>[number];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  const name = startOfSentence(formatMonth(month.periodCode, language), language);
  return (
    <FormDialog onClose={onClose}>
      <FormDialogHeader
        title={month.partial ? t("maintenance.overview.offRoad.monthPartial", { month: name }) : name}
        description={t("maintenance.overview.offRoad.valueHeader")}
      />
      {month.vehicles.length === 0 ? (
        <p className="p-4 text-sm">{t("maintenance.overview.offRoad.monthNone")}</p>
      ) : (
        <>
          <ul data-slot="off-road-vehicles" className="min-h-0 flex-1 divide-y overflow-y-auto">
            {month.vehicles.map(({ assetId, days }) => {
              const vehicle = usage.vehicles.find((row) => row.assetId === assetId);
              return (
                <li key={assetId}>
                  <Link
                    to="/assets/$assetId/maintenance"
                    params={{ assetId }}
                    className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{vehicle?.assetCode}</span>
                      {vehicle?.registrationNumber != null && (
                        <span className="text-muted-foreground">{` · ${vehicle.registrationNumber}`}</span>
                      )}
                    </span>
                    <span className="tabular-nums">{t("maintenance.overview.offRoad.days", { days })}</span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="flex shrink-0 justify-between gap-4 border-t px-4 py-3 font-semibold">
            <span>{t("maintenance.overview.offRoad.total")}</span>
            <span className="tabular-nums">{t("maintenance.overview.offRoad.days", { days: month.days })}</span>
          </p>
        </>
      )}
    </FormDialog>
  );
}

export function maintenanceTiles(
  summary: MaintenanceSummary | undefined,
  t: Translate,
  language: string | undefined,
): MetricTile[] {
  const tiles: MetricTile[] = [
    {
      id: "new-problems",
      label: t("maintenance.metrics.newProblems"),
      value: summary === undefined ? null : String(summary.unplannedIssues),
      tone: (summary?.unplannedSafetyCritical ?? 0) > 0 ? "warning" : "neutral",
      hint: t("maintenance.metrics.newProblemsHint", { count: summary?.unplannedSafetyCritical ?? 0 }),
      link: { to: "/maintenance/problems", search: { only: "to-plan" } },
    },
    {
      id: "off-the-road",
      label: t("maintenance.overview.tiles.offTheRoad"),
      value: summary === undefined ? null : String(summary.grounded),
      tone: (summary?.grounded ?? 0) > 0 ? "warning" : "neutral",
      hint:
        summary?.firstGrounded == null
          ? t("maintenance.metrics.groundedHint")
          : t("maintenance.overview.tiles.offTheRoadSince", {
              code: summary.firstGrounded.assetCode,
              date: formatDate(summary.firstGrounded.since, language),
            }),
      // The grounded trucks are a list of trucks, so the tile opens it there.
      link: { to: "/assets/list", search: { availability: "GROUNDED" } },
    },
    {
      id: "work-orders-open",
      label: t("maintenance.overview.tiles.workOrdersOpen"),
      value: summary === undefined ? null : String(summary.openWorkOrders),
      hint: t("maintenance.overview.tiles.workOrdersOpenHint", {
        count: (summary?.waitingApproval ?? 0) + (summary?.waitingCompletion ?? 0),
      }),
      link: { to: "/maintenance/work-orders", search: { only: "open" } },
    },
    {
      id: "repair-days",
      label: t("maintenance.metrics.repairDays"),
      value:
        summary?.averageRepairDays == null
          ? null
          : summary.averageRepairDays === 0
            ? t("maintenance.metrics.repairDaysShort")
            : t("maintenance.metrics.repairDaysValue", { days: summary.averageRepairDays }),
      hint: t("maintenance.metrics.repairDaysHint", {
        count: summary?.repairsCounted ?? 0,
        window: summary?.repairWindowDays ?? 90,
      }),
    },
  ];
  // Withheld from a role that may not read work-order costs: the tile goes.
  if (summary === undefined || summary.repairCost !== null) {
    const cost = summary?.repairCost ?? null;
    tiles.push({
      id: "repair-cost",
      label: t("maintenance.overview.tiles.repairCost"),
      ...moneyMetric(cost?.amountMinor, cost?.currency),
      hint: t("maintenance.overview.tiles.repairCostHint", {
        count: cost?.workOrders ?? 0,
        window: summary?.repairWindowDays ?? 90,
      }),
      link: { to: "/maintenance/work-orders", search: { status: "COMPLETED" } },
    });
  }
  return tiles;
}
