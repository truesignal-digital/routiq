import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DataTableColumn } from "@/components/data-table.js";
import type { ActivityListItem } from "@routiq/contracts";
import { tripStatusText, TripStatusBadge } from "@/activities/TripStatusBadge.js";
import { exportDay } from "@/components/table-export";
import { formatDate, localizedLabel } from "@/lib/format.js";
import { NotRecorded } from "@/components/not-recorded.js";

export type ActivityColumnId =
  | "activityNumber"
  | "status"
  | "activityType"
  | "startedAt"
  | "endedAt"
  | "primaryAssetCode"
  | "customerName"
  | "legCount"
  | "crewCount";

/** Where the trip went, once its legs say so. */
function tripRoute({ originName, destinationName }: ActivityListItem, t: TFunction): string | undefined {
  return originName === null || destinationName === null
    ? undefined
    : t("activities.detail.routeValue", { from: originName, to: destinationName });
}

/**
 * One definition per column, shared by every screen that lists jobs.
 *
 * `enableSorting` marks exactly the fields `/v1/activities` declares as
 * sortable; a header control over anything else could only reorder the loaded
 * page and would misrepresent everything past the cursor (ADR-0003).
 */
function buildColumns(
  t: TFunction,
  locale: string,
): Record<ActivityColumnId, DataTableColumn<ActivityListItem>> {
  return {
    activityNumber: {
      accessorKey: "activityNumber",
      header: t("activities.columns.activityNumber"),
      enableSorting: true,
      meta: { phone: "meta", phoneOrder: 3, label: t("activities.columns.activityNumber") },
      cell: ({ row }) => (
        <span className="whitespace-nowrap tabular-nums">{row.original.activityNumber}</span>
      ),
    },
    status: {
      accessorKey: "status",
      header: t("activities.columns.status"),
      meta: {
        phone: "status",
        label: t("activities.columns.status"),
        exportValue: (trip) => tripStatusText(trip, t),
      },
      cell: ({ row }) => <TripStatusBadge trip={row.original} />,
    },
    activityType: {
      id: "activityType",
      header: t("activities.detail.route"),
      enableHiding: false,
      meta: {
        phone: "title",
        label: t("activities.detail.route"),
        // A trip is where it went; its type leads only when no leg says.
        phoneText: (trip) => tripRoute(trip, t) ?? localizedLabel(trip.activityType, locale),
        exportValue: [
          { label: t("activities.detail.route"), value: (trip) => tripRoute(trip, t) ?? null },
          { label: t("activities.detail.type"), value: (trip) => localizedLabel(trip.activityType, locale) },
        ],
      },
      cell: ({ row }) => {
        const route = tripRoute(row.original, t);
        const type = localizedLabel(row.original.activityType, locale);
        return route === undefined ? (
          <span className="whitespace-normal">{type}</span>
        ) : (
          <span className="block whitespace-normal">
            {route}
            <span className="block text-xs font-normal text-muted-foreground">{type}</span>
          </span>
        );
      },
    },
    startedAt: {
      accessorKey: "startedAt",
      header: t("activities.columns.startedAt"),
      enableSorting: true,
      meta: { phone: "meta", phoneOrder: 2, label: t("activities.columns.startedAt"), exportValue: (trip) => exportDay(trip.startedAt) },
      cell: ({ row }) =>
        row.original.startedAt === null ? <NotRecorded /> : formatDate(row.original.startedAt, locale, "short"),
    },
    endedAt: {
      accessorKey: "endedAt",
      header: t("activities.columns.endedAt"),
      enableSorting: false,
      meta: { phone: "hidden", label: t("activities.columns.endedAt"), exportValue: (trip) => exportDay(trip.endedAt) },
      cell: ({ row }) =>
        row.original.endedAt === null ? <NotRecorded /> : formatDate(row.original.endedAt, locale, "short"),
    },
    primaryAssetCode: {
      accessorKey: "primaryAssetCode",
      header: t("activities.columns.primaryAsset"),
      meta: { phone: "meta", phoneOrder: 1, label: t("activities.columns.primaryAsset") },
      cell: ({ row }) => (
        <span className="whitespace-nowrap tabular-nums">
          {row.original.primaryAssetCode ?? <NotRecorded />}
        </span>
      ),
    },
    customerName: {
      accessorKey: "customerName",
      header: t("activities.columns.customer"),
      meta: { phone: "hidden", label: t("activities.columns.customer") },
      cell: ({ row }) => (
        <span className="whitespace-normal">{row.original.customerName ?? <NotRecorded />}</span>
      ),
    },
    legCount: {
      accessorKey: "legCount",
      header: t("activities.columns.legs"),
      meta: { phone: "hidden", align: "right", label: t("activities.columns.legs") },
      cell: ({ row }) => (
        <span className="tabular-nums">{row.original.legCount}</span>
      ),
    },
    crewCount: {
      accessorKey: "crewCount",
      header: t("activities.columns.crewCount"),
      enableSorting: false,
      meta: { phone: "hidden", align: "right", label: t("activities.columns.crewCount") },
      cell: ({ row }) => (
        <span className="tabular-nums">{row.original.crewCount}</span>
      ),
    },
  };
}

export function useActivityColumns(
  ids: readonly ActivityColumnId[],
): DataTableColumn<ActivityListItem>[] {
  const { t, i18n } = useTranslation();
  return useMemo(() => {
    const columns = buildColumns(t, i18n.language);
    return ids.map((id) => columns[id]);
  }, [t, i18n.language, ids]);
}
