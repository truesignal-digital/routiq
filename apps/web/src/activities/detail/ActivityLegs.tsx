import { useMemo } from "react";
import type { ActivityDetail } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { LegLoadBadge } from "@/activities/TripStatusBadge.js";
import { DataTable, type DataTableColumn } from "@/components/data-table";
import { NotRecorded } from "@/components/not-recorded.js";
import { exportMoment } from "@/components/table-export";
import { formatDateTime } from "@/lib/format.js";

type Leg = ActivityDetail["legs"][number];

export interface ActivityLegsProps {
  legs: ActivityDetail["legs"];
}

/** A trip's legs in the order of its paper sheet. */
export function ActivityLegs({ legs }: ActivityLegsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const columns = useMemo<DataTableColumn<Leg>[]>(() => {
    // A column nobody filled in is a column that only adds scrolling.
    const filled = (key: keyof Leg) => legs.some((leg) => leg[key] !== null);
    const heading = (key: string) => {
      const header = t(`activities.detail.legsTable.${key}`);
      return { id: key, header, enableSorting: false, label: header };
    };
    const column = (key: string, rest: Omit<DataTableColumn<Leg>, "meta"> & { meta: Omit<DataTableColumn<Leg>["meta"], "label"> }) => {
      const { label, ...head } = heading(key);
      return { ...head, ...rest, meta: { ...rest.meta, label } } as DataTableColumn<Leg>;
    };
    const moment = (key: "departedAt" | "arrivedAt", name: string) =>
      column(name, {
        meta: {
          phone: "meta",
          phoneText: (leg) => (leg[key] === null ? null : formatDateTime(leg[key], locale, "short")),
          exportValue: (leg) => exportMoment(leg[key]),
        },
        cell: ({ row }) =>
          row.original[key] === null ? <NotRecorded /> : (
            <span className="whitespace-nowrap tabular-nums">{formatDateTime(row.original[key], locale, "short")}</span>
          ),
      });
    const km = (leg: Leg) => (leg.distanceKm === null ? null : t("activities.detail.km", { count: leg.distanceKm }));
    const load = (leg: Leg) => (leg.loadState === null ? null : <LegLoadBadge state={leg.loadState} />);
    return [
      column("number", {
        meta: { phone: "title", phoneText: (leg) => `${leg.legNo}.`, exportValue: (leg) => leg.legNo },
        cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{row.original.legNo}</span>,
      }),
      column("route", {
        meta: {
          phone: "title",
          phoneText: (leg) => ` ${leg.originName} → ${leg.destinationName}`,
          exportValue: (leg) => `${leg.originName} → ${leg.destinationName}`,
        },
        cell: ({ row }) => `${row.original.originName} → ${row.original.destinationName}`,
      }),
      ...(filled("departedAt") ? [moment("departedAt", "departed")] : []),
      ...(filled("arrivedAt") ? [moment("arrivedAt", "arrived")] : []),
      ...(filled("loadState")
        ? [
            column("load", {
              meta: {
                phone: "status",
                phoneText: load,
                exportValue: (leg) => (leg.loadState === null ? null : t(`activities.record.legs.loadStates.${leg.loadState}`)),
              },
              cell: ({ row }) => load(row.original) ?? <NotRecorded />,
            }),
          ]
        : []),
      ...(filled("distanceKm")
        ? [
            column("distance", {
              meta: { phone: "value", align: "right", phoneText: km, exportValue: (leg) => leg.distanceKm },
              cell: ({ row }) => <span className="tabular-nums">{km(row.original) ?? <NotRecorded />}</span>,
            }),
          ]
        : []),
      ...(filled("passengerCount")
        ? [
            column("passengers", {
              meta: {
                phone: "meta",
                align: "right",
                phoneText: (leg) =>
                  leg.passengerCount === null ? null : t("activities.detail.legsTable.passengerCount", { count: leg.passengerCount }),
                exportValue: (leg) => leg.passengerCount,
              },
              cell: ({ row }) => <span className="tabular-nums">{row.original.passengerCount ?? <NotRecorded />}</span>,
            }),
          ]
        : []),
    ];
  }, [legs, locale, t]);

  if (legs.length === 0) return null;
  return (
    <DataTable
      columns={columns}
      data={legs}
      getRowId={(leg) => leg.id}
      exportAs={{ fileName: t("dataTable.fileNames.legs") }}
    />
  );
}
