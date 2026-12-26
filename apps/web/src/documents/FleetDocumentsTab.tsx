import { useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMeContext } from "@/auth/me.js";
import { canReadFleetDocuments } from "@/assets/trucksTabs.js";
import { DataTable, type DataTableColumn, type DataTableFilter } from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { PermissionDenied } from "@/components/permission-denied.js";
import { exportDay } from "@/components/table-export";
import { formatDate, localizedLabel } from "@/lib/format.js";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import {
  FLEET_DOCUMENT_FILTERS,
  FLEET_DOCUMENT_WINDOW_DAYS,
  fleetDocumentLink,
  fleetDocumentRows,
  fleetDocumentsTruncated,
  type FleetDocumentRow,
} from "@/overview/fleet-documents.js";
import { RenewalStatusBadge } from "./DocumentStatusBadge.js";
import { useComingUp, useTodo } from "@/overview/useFleetAttention.js";

const FILTER_KEYS = ["expiry"] as const;

/**
 * Trucks › Documents (#665): the fleet's papers that need someone, expired
 * first and then those due in the next 30 days, from the same reads the
 * Overview counts (`/v1/todo`, `/v1/coming-up`), so its tile and this list
 * agree. A paper is renewed on its truck, where the row leads.
 */
export function FleetDocumentsTab() {
  const { t } = useTranslation();
  const me = useMeContext();
  if (me !== undefined && !canReadFleetDocuments(me.role, me.enabledModules)) {
    return (
      <PermissionDenied
        title={t("assets.page.tabs.documents")}
        icon={<FileText className="size-7" aria-hidden />}
        code="ROLE_FORBIDDEN"
      />
    );
  }
  return <FleetDocuments />;
}

function FleetDocuments() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [filterValues, setFilterValues] = useUrlFilters(FILTER_KEYS);
  const { expiry } = filterValues;
  const comingUpQuery = useComingUp(FLEET_DOCUMENT_WINDOW_DAYS);
  const todoQuery = useTodo();
  const language = i18n.resolvedLanguage;

  const rows = useMemo(
    () =>
      fleetDocumentRows(todoQuery.data, comingUpQuery.data).filter((row) => expiry === undefined || row.state === expiry),
    [todoQuery.data, comingUpQuery.data, expiry],
  );

  const columns = useMemo<DataTableColumn<FleetDocumentRow>[]>(() => {
    const typeOf = (row: FleetDocumentRow) =>
      localizedLabel({ labelFr: row.typeLabelFr, labelEn: row.typeLabelEn }, language);
    const stateOf = (row: FleetDocumentRow) =>
      row.state === "EXPIRED"
        ? t("assets.documents.expiredDays", { days: Math.abs(row.daysLeft ?? 0) })
        : t("assets.documents.dueDays", { days: row.daysLeft ?? 0 });
    return [
      {
        id: "asset",
        header: t("assets.documents.columns.asset"),
        meta: { phone: "title", label: t("assets.documents.columns.asset"), exportValue: (row) => row.asset?.assetCode ?? null },
        cell: ({ row }) => <span className="tabular-nums whitespace-nowrap">{row.original.asset?.assetCode}</span>,
      },
      {
        id: "type",
        header: t("assets.documents.columns.type"),
        meta: { phone: "meta", label: t("assets.documents.columns.type"), exportValue: typeOf },
        cell: ({ row }) => typeOf(row.original),
      },
      {
        id: "expiresAt",
        header: t("assets.documents.columns.expiresAt"),
        meta: {
          phone: "value",
          label: t("assets.documents.columns.expiresAt"),
          exportValue: (row) => exportDay(row.expiresAt),
        },
        cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.expiresAt, language, "short")}</span>,
      },
      {
        id: "state",
        header: t("assets.documents.columns.state"),
        meta: { phone: "status", label: t("assets.documents.columns.state"), exportValue: stateOf },
        cell: ({ row }) => (
          <RenewalStatusBadge expired={row.original.state === "EXPIRED"}>{stateOf(row.original)}</RenewalStatusBadge>
        ),
      },
    ];
  }, [t, language]);

  const filters: DataTableFilter[] = [
    {
      columnId: "expiry",
      type: "select",
      placeholder: t("assets.documents.columns.state"),
      options: FLEET_DOCUMENT_FILTERS.map((value) => ({
        value,
        label: t(`assets.documents.filters.${value}`, { days: FLEET_DOCUMENT_WINDOW_DAYS }),
      })),
    },
  ];

  const isPending = comingUpQuery.isPending || todoQuery.isPending;
  const isError = comingUpQuery.isError || todoQuery.isError;

  return (
    <div data-slot="fleet-documents" className="flex flex-col gap-4">
      {fleetDocumentsTruncated(todoQuery.data, comingUpQuery.data) && (
        <p className="text-xs text-muted-foreground">{t("assets.overview.due.truncated")}</p>
      )}
      {isError ? (
        <ErrorState
          message={t("assets.documents.loadFailed")}
          retryLabel={t("assets.retry")}
          onRetry={() => {
            void comingUpQuery.refetch();
            void todoQuery.refetch();
          }}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.key}
          filters={filters}
          filterValues={filterValues}
          onFilterChange={setFilterValues}
          exportAs={{ fileName: t("dataTable.fileNames.documents") }}
          primaryColumn={{ columnId: "asset" }}
          onRowClick={(row) => {
            const link = fleetDocumentLink(row);
            if (link !== undefined) void navigate({ to: link.to, ...(link.search === undefined ? {} : { search: link.search }) });
          }}
          emptyState={
            isPending ? (
              <LoadingState label={t("assets.documents.loading")} />
            ) : (
              <EmptyState
                icon={<FileText className="size-7" aria-hidden />}
                message={t(expiry === "EXPIRED" ? "assets.documents.emptyExpired" : "assets.documents.empty", {
                  days: FLEET_DOCUMENT_WINDOW_DAYS,
                })}
              />
            )
          }
        />
      )}
    </div>
  );
}
