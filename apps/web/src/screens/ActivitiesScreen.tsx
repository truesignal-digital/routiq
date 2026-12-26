import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { SortingState, VisibilityState } from "@tanstack/react-table";
import { Printer, Route, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ACTIVITY_MISSING_FILTERS } from "@routiq/contracts";
import {
  DataTable,
  type DataTableFilter,
  type DataTableFilterValues,
} from "@/components/data-table";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { everyPage } from "@/components/table-export";
import { useUrlFilters } from "@/lib/use-url-filters.js";
import { useMeContext } from "@/auth/me.js";
import {
  useActivityColumns,
  type ActivityColumnId,
} from "@/activities/activityColumns.js";
import { canRecordActivities } from "@/activities/permissions.js";
import { useActivities } from "@/activities/useActivities.js";
import { usePrint } from "@/print/usePrint.js";
import { contributes } from "@/modules/manifest.js";
import { useAssetOptions } from "@/assets/useAssetOptions.js";
import { useCommandLabel } from "@/commands/labels.js";
import { toSortParam } from "@/lib/sort-param.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";
import { tripPapers } from "@/activities/papers.js";

const STATUS_OPTIONS = ["OPEN", "CLOSED"] as const;

/** The list's filters, all in the URL so a tile's view is a link (#302). */
const URL_FILTERS = ["status", "completeness", "from", "to", "missing", "assetId"] as const;

/**
 * One filter for what a closed trip lacks. The URL keeps its two keys, so the
 * Overview's links still open the list they count: a named fact wins over
 * "something missing".
 */
const GAPS = "gaps";

function gapsToUrl(value: string | undefined): { missing?: string; completeness?: string } {
  if (value === undefined || value === "") return {};
  return ACTIVITY_MISSING_FILTERS.some((option) => option === value) ? { missing: value } : { completeness: value };
}

/** Module-level so the column memo holds across renders. */
const LIST_COLUMNS: readonly ActivityColumnId[] = [
  "activityType",
  "status",
  "startedAt",
  "endedAt",
  "primaryAssetCode",
  "customerName",
  "activityNumber",
  "legCount",
  "crewCount",
];

/** Two counts few people sort trips by: one tap away in the columns menu. */
const HIDDEN_AT_FIRST: VisibilityState = { legCount: false, crewCount: false };

/** Mirrors the read's own default so the header shows the order in force. */
const DEFAULT_SORTING: SortingState = [{ id: "startedAt", desc: true }];

/**
 * Trips › Trips (#665): the trip list, starting with its search and filters.
 * The tiles that sat above it moved into the Overview, and each opens this
 * list already filtered through the URL.
 */
export function ActivitiesScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const me = useMeContext();
  const print = usePrint();
  // Fuel is a money fact: the server counts it only while Money is on.
  const fuelCounted = contributes("fields", "trip.money", me?.enabledModules);
  const missingOptions = useMemo(
    () => ACTIVITY_MISSING_FILTERS.filter((option) => option !== "fuel" || fuelCounted),
    [fuelCounted],
  );
  // No branch named, so the picker follows the shell's agency like the list it
  // filters — offering a truck whose activities this list can never show would
  // only produce an empty table. It drains the full asset cursor; pilot
  // workspaces are intentionally small enough for that tradeoff.
  const assetOptions = useAssetOptions();

  const [urlFilters, setUrlFilters] = useUrlFilters(URL_FILTERS);
  const filterValues = useMemo<DataTableFilterValues>(() => {
    const { missing, completeness, ...rest } = urlFilters;
    const gaps = missing ?? completeness;
    return gaps === undefined ? rest : { ...rest, [GAPS]: gaps };
  }, [urlFilters]);
  const setFilterValues = ({ [GAPS]: gaps, ...rest }: DataTableFilterValues) =>
    setUrlFilters({ ...rest, ...gapsToUrl(gaps) });

  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(HIDDEN_AT_FIRST);
  const [sorting, setSorting] = useState<SortingState>(DEFAULT_SORTING);
  const sort = toSortParam(sorting);

  // `/v1/activities` does the filtering; the table never narrows rows itself,
  // or the counts would describe the page instead of the fleet. The branch is
  // absent on purpose: `useActivities` is a branch-scoped read, so the shell's
  // agency reaches it without this screen passing anything.
  const activitiesQuery = useActivities({
    ...(filterValues["status"] ? { status: filterValues["status"] } : {}),
    ...(filterValues["assetId"] ? { assetId: filterValues["assetId"] } : {}),
    ...(filterValues["from"] ? { from: filterValues["from"] } : {}),
    ...(filterValues["to"] ? { to: filterValues["to"] } : {}),
    ...gapsToUrl(filterValues[GAPS]),
    ...(sort ? { sort } : {}),
  });

  const filters = useMemo<DataTableFilter[]>(
    () => [
      {
        columnId: "from",
        columnIds: ["from", "to"],
        type: "dates",
        placeholder: t("activities.columns.startedAt"),
      },
      {
        columnId: "status",
        type: "select",
        placeholder: t("activities.filters.status"),
        options: STATUS_OPTIONS.map((status) => ({
          value: status,
          label: t(`activities.status.${status}`),
        })),
      },
      {
        columnId: GAPS,
        type: "select",
        more: true,
        placeholder: t("activities.filters.gaps"),
        options: (["COMPLETE_WITH_EXCEPTIONS", ...missingOptions, "COMPLETE"] as const).map((value) => ({
          value,
          label: t(`activities.filters.gapOptions.${value}`),
        })),
      },
      // No branch filter: the header switcher is the one place branch scope is
      // set, so a second control here could only contradict it.
      {
        columnId: "assetId",
        type: "select",
        more: true,
        placeholder: t("activities.filters.asset"),
        options: assetOptions,
      },
    ],
    [assetOptions, t, missingOptions],
  );

  const columns = useActivityColumns(LIST_COLUMNS);
  const allActivities = activitiesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <BranchScopeLine
        className="mb-3"
        count={activitiesQuery.isPending ? undefined : allActivities.length}
        hasMore={activitiesQuery.hasNextPage ?? false}
      />

      {activitiesQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("activities.loadFailed")}
          retryLabel={t("activities.retry")}
          onRetry={() => void activitiesQuery.refetch()}
        />
      ) : (
        <div>
          <DataTable
            columns={columns}
            data={allActivities}
            filters={filters}
            filterValues={filterValues}
            onFilterChange={setFilterValues}
            exportAs={{ fileName: t("dataTable.fileNames.trips"), loadAll: () => everyPage(activitiesQuery) }}
            listActions={
              canRecordActivities(me?.role, me?.enabledModules)
                ? [
                    {
                      key: "printBlank",
                      label: t("common.printBlank"),
                      icon: Printer,
                      onSelect: () => print(async (context) => (await tripPapers()).blankTripPaper(context)),
                    },
                  ]
                : []
            }
            enableColumnVisibility
            columnVisibility={columnVisibility}
            onColumnVisibilityChange={setColumnVisibility}
            sorting={sorting}
            defaultSorting={DEFAULT_SORTING}
            onSortingChange={setSorting}
            primaryColumn={{ columnId: "activityType" }}
            onRowClick={(activity) =>
              void navigate({
                to: "/activities/$activityId",
                params: { activityId: activity.id },
              })
            }
            // Keyset, never a page count: a cursor cannot honestly say
            // "page 3 of 12" (ADR-0003).
            loadMore={{
              hasNextPage: activitiesQuery.hasNextPage ?? false,
              isFetching: activitiesQuery.isFetchingNextPage,
              onLoadMore: () => void activitiesQuery.fetchNextPage(),
            }}
            emptyState={
              activitiesQuery.isPending ? (
                <LoadingState label={t("activities.loading")} />
              ) : Object.values(filterValues).some((value) => value !== "") ? (
                <EmptyState icon={<Search className="size-7" aria-hidden />} message={t("dataTable.noMatch")} />
              ) : (
                <BranchScopedEmptyState
                  icon={<Route className="size-7" aria-hidden />}
                  message={t("activities.branchEmptyHint")}
                  firstRun={{
                    message: t("activities.emptyHint"),
                    ...(canRecordActivities(me?.role, me?.enabledModules)
                      ? {
                          action: {
                            label: label("record-journey-sheet"),
                            onClick: () => void navigate({ to: "/activities/record" }),
                          },
                        }
                      : {}),
                  }}
                />
              )
            }
          />
        </div>
      )}
    </>
  );
}
