import { Link } from "@tanstack/react-router";
import type { FleetUsageResponse, MaintenanceSummary } from "@routiq/contracts";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MetricStrip, metricTiles, moneyMetric, type MetricTile } from "@/components/metric-strip.js";
import { MonthColumns } from "@/components/overview/month-columns.js";
import { TO_DO_LIMIT, ToDoList } from "@/components/overview/to-do-list.js";
import { ErrorState } from "@/components/page";
import { useMeContext } from "@/auth/me.js";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { todoItem } from "@/dashboard/attention-words.js";
import { useTodo } from "@/dashboard/useFleetAttention.js";
import { formatCount, formatDate, formatMonth } from "@/lib/format.js";
import { PAGE_USAGE_RANGE, useFleetUsage } from "@/overview/useFleetUsage.js";
import { roleLanding } from "@/shell/landing.js";
import { useMaintenanceSummary } from "./useMaintenance.js";

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * Maintenance › Overview (#665, dashboards.html#maintenance): what is off the
 * road, for how long and at what cost. Repair cost comes from work orders
 * only, and only for the roles allowed to read it; nothing here is revenue or
 * profit, so a technician sees all of it.
 */
export function MaintenanceOverview() {
  const { t, i18n } = useTranslation();
  const summaryQuery = useMaintenanceSummary();
  const usageQuery = useFleetUsage(PAGE_USAGE_RANGE);
  const summary = summaryQuery.data;
  const language = i18n.resolvedLanguage;
  const tiles = metricTiles(maintenanceTiles(summary, t, language));

  return (
    <div data-slot="maintenance-overview" className="flex flex-col gap-5">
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
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Maintenance off: no day is counted off the road, so the chart goes. */}
        {(usageQuery.isPending || usageQuery.isError || usageQuery.data?.offRoadByMonth != null) && (
          <OffRoadCard usage={usageQuery.data} isError={usageQuery.isError} onRetry={() => void usageQuery.refetch()} />
        )}
        {/* On a phone people act first: To do comes before the chart. */}
        <ToDoCard />
      </div>
    </div>
  );
}

/**
 * The same rows as the first page's To do, so the two never disagree. A
 * technician opens on this page and has no other list, so theirs is everything
 * that waits for them: repairs, deliveries, transfers, documents.
 */
function ToDoCard() {
  const { t, i18n } = useTranslation();
  const me = useMeContext();
  const [all, setAll] = useState(false);
  const firstPage = roleLanding(me?.role, me?.enabledModules) === "/maintenance";
  const todo = useTodo(me !== undefined, firstPage ? undefined : "repairs");
  const rows = todo.data?.rows ?? [];
  return (
    <Card className="order-first lg:order-none">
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
        ) : todo.data === undefined ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <>
            <ToDoList
              items={rows.map((row) => todoItem(row, t, i18n.resolvedLanguage))}
              empty={t(firstPage ? "dashboard.todo.empty" : "maintenance.overview.todo.empty")}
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
      </CardContent>
    </Card>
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
