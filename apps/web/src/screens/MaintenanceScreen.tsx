import { useState } from "react";
import { useMatches, useNavigate, useSearch } from "@tanstack/react-router";
import type { VisibilityState } from "@tanstack/react-table";
import { ClipboardList, FileWarning, Printer } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { IssueListItem, WorkOrderListItem } from "@routiq/contracts";
import { issueStatuses, workOrderStatuses } from "@routiq/contracts";
import { DataTable, type DataTableFilter, type DataTableFilterValues } from "@/components/data-table";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { TabSkeleton } from "@/components/page-skeletons.js";
import { everyPage } from "@/components/table-export";
import { Button } from "@/components/ui/button";
import { useMeContext } from "@/auth/me.js";
import { useActiveSession } from "@/auth/store.js";
import { useCommandLabel } from "@/commands/labels.js";
import { useIssueColumns, useWorkOrderColumns } from "@/maintenance/columns.js";
import { usePrint } from "@/print/usePrint.js";
import { recordNumberText } from "@/lib/record-number.js";
import {
  CancelWorkOrderDialog,
  CompleteWorkOrderDialog,
  CreateWorkOrderDialog,
  IssueDecisionDialog,
  IssueSeverityDialog,
  NotRepairedDialog,
  ReleaseAssetDialog,
  ReportIssueDialog,
  WorkOrderDecisionDialog,
  type MaintenanceDialog,
} from "@/maintenance/MaintenanceDialogs.js";
import {
  canApproveWorkOrders,
  canManageWorkOrders,
  canReleaseAssets,
  canReportIssues,
  workOrderMoneyShown,
  type WorkOrderMoneyShown,
} from "@/maintenance/permissions.js";
import {
  useIssues,
  useMaintenanceSummary,
  useWorkOrders,
} from "@/maintenance/useMaintenance.js";
import {
  issueView,
  issueViewParams,
  workOrderListParams,
  workOrderView,
  type IssueView,
  type WorkOrderView,
} from "@/maintenance/status.js";
import { MaintenanceOverview } from "@/maintenance/MaintenanceOverview.js";
import { MaintenanceRecordPanel } from "@/maintenance/MaintenanceRecordPanel.js";
import { useRowSteps } from "@/maintenance/useRowSteps.js";
import { WorkOrderSheet } from "@/maintenance/WorkOrderSheet.js";
import { panelParam } from "@/vehicle/model.js";
import { BranchScopedEmptyState } from "@/shell/BranchScopeNotices.js";
import { problemReportPapers } from "@/maintenance/papers.js";

const WORK_ORDER_VIEWS: readonly WorkOrderView[] = [
  "open",
  "to-approve",
  "APPROVED",
  "COMPLETED",
  "REJECTED",
  "CANCELLED",
];
const ISSUE_VIEWS: readonly IssueView[] = ["to-plan", ...issueStatuses];

/** On the file and in the columns menu, off the screen until asked for. */
const ISSUE_COLUMNS_OFF = { category: false, workOrders: false, branch: false, reportedBy: false };
const WORK_ORDER_COLUMNS_OFF = { completedAt: false };

type MaintenanceTab = "overview" | "problems" | "work-orders";

const MAINTENANCE_TAB_PATH = {
  overview: "/maintenance",
  problems: "/maintenance/problems",
  "work-orders": "/maintenance/work-orders",
} as const satisfies Record<MaintenanceTab, string>;

/**
 * The tab the router has matched. Read from the matches rather than the
 * address, so a tab never renders before its own route (and the search it
 * reads) is the active match.
 */
export function maintenanceTabOf(routeId: string | undefined): MaintenanceTab {
  if (routeId === "/app/maintenance/problems") return "problems";
  if (routeId === "/app/maintenance/work-orders") return "work-orders";
  return "overview";
}

/**
 * The Maintenance page (#665, dashboards.html#maintenance): one header over
 * Overview, Problems and Work orders, each tab with its own address. The
 * header's button and the rows' actions open the same dialogs, so one screen
 * holds them and draws the tab the address names. The header starts what the
 * tab lists: a problem on Problems, a work order elsewhere, or a problem for
 * whoever cannot open one. The shell opens it only
 * while Maintenance is on (`ModulePageGate`).
 */
export function MaintenanceScreen() {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const me = useMeContext();
  const tab = maintenanceTabOf(useMatches({ select: (matches) => matches.at(-1)?.routeId }));
  // The router draws this screen as soon as the page's own reads are in; the Overview's may still be on the way.
  const tabPending = useMatches({ select: (matches) => matches.at(-1)?.status === "pending" });

  const permissions = {
    manage: canManageWorkOrders(me?.role, me?.enabledModules),
    approve: canApproveWorkOrders(me?.role, me?.enabledModules),
    release: canReleaseAssets(me?.role, me?.enabledModules),
  };
  const canReport = canReportIssues(me?.role, me?.enabledModules);

  // The Problems tab's count: the problems whose repair nobody has planned, as in the menu.
  const summaryQuery = useMaintenanceSummary();
  const [dialog, setDialog] = useState<MaintenanceDialog>({ kind: "none" });
  // The sheet and the work-order form look signalements up whatever the tab's
  // filter says: a closed one still names the grounding and the linked fault.
  const allIssuesQuery = useIssues();
  const issues = allIssuesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const money = workOrderMoneyShown(me?.role, me?.enabledModules);
  const waiting = summaryQuery.data?.unplannedIssues;

  const tabs: ModulePageTab<MaintenanceTab>[] = (["overview", "problems", "work-orders"] as const).map((key) => ({
    key,
    label: t(`maintenance.page.tabs.${key}`),
    to: MAINTENANCE_TAB_PATH[key],
    ...(key === "problems" && waiting !== undefined
      ? { count: waiting, countLabel: t("maintenance.page.tabs.waitingCount", { count: waiting }) }
      : {}),
  }));

  const dismiss = () => setDialog({ kind: "none" });
  const startWorkOrder = permissions.manage ? () => setDialog({ kind: "create-work-order" }) : undefined;
  const startReport = canReport ? () => setDialog({ kind: "report-issue" }) : undefined;
  const startsWorkOrder = startWorkOrder !== undefined && tab !== "problems";
  const start = startsWorkOrder ? startWorkOrder : startReport;
  const StartIcon = startsWorkOrder ? ClipboardList : FileWarning;

  return (
    <ModulePage
      title={t("maintenance.title")}
      tabsLabel={t("maintenance.page.tabs.label")}
      tabs={tabs}
      active={tab}
      action={
        start && (
          // The inbox's own next step is the filled button there.
          <Button type="button" variant={tab === "overview" ? "outline" : "default"} onClick={start}>
            <StartIcon className="size-4" aria-hidden />
            {label(startsWorkOrder ? "create-work-order" : "report-issue")}
          </Button>
        )
      }
    >
      {tab === "overview" && (tabPending ? <TabSkeleton /> : <MaintenanceOverview onAction={setDialog} />)}
      {tab === "problems" && <ProblemsTab onAction={setDialog} onStart={startReport} />}
      {tab === "work-orders" && (
        <WorkOrdersTab
          issues={issues}
          permissions={permissions}
          money={money}
          onAction={setDialog}
          onStart={startWorkOrder}
        />
      )}

      <MaintenanceRecordPanel />

      {dialog.kind === "report-issue" && <ReportIssueDialog onDismiss={dismiss} />}
      {dialog.kind === "create-work-order" && (
        <CreateWorkOrderDialog
          issue={dialog.issue}
          onDismiss={dismiss}
        />
      )}
      {dialog.kind === "complete" && (
        <CompleteWorkOrderDialog workOrder={dialog.workOrder} onDismiss={dismiss} />
      )}
      {dialog.kind === "cancel" && (
        <CancelWorkOrderDialog workOrder={dialog.workOrder} onDismiss={dismiss} />
      )}
      {dialog.kind === "decide-work-order" && (
        <WorkOrderDecisionDialog
          workOrder={dialog.workOrder}
          decision={dialog.decision}
          onDismiss={dismiss}
        />
      )}
      {dialog.kind === "not-repaired" && (
        <NotRepairedDialog workOrder={dialog.workOrder} onDismiss={dismiss} />
      )}
      {dialog.kind === "decide-issue" && (
        <IssueDecisionDialog
          issue={dialog.issue}
          decision={dialog.decision}
          onDismiss={dismiss}
        />
      )}
      {dialog.kind === "issue-severity" && (
        <IssueSeverityDialog issue={dialog.issue} raise={dialog.raise} onDismiss={dismiss} />
      )}
      {dialog.kind === "release" && (
        <ReleaseAssetDialog subject={dialog.subject} onDismiss={dismiss} />
      )}
    </ModulePage>
  );
}

function oneOf<const T extends string>(known: readonly T[], value: string | undefined): T | undefined {
  return known.find((option) => option === value);
}

/** Only the values that are set: an address and a filter bar both leave the others out. */
function filled<T extends Record<string, string | undefined>>(values: T) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value)) as {
    [K in keyof T]?: NonNullable<T[K]>;
  };
}

/**
 * Maintenance › Problems: the signalements, in the view the URL names, where
 * the Overview's tile puts the ones to plan. A row opens the problem in the
 * side panel over the list.
 */
function ProblemsTab({
  onAction,
  onStart,
}: {
  onAction: (dialog: MaintenanceDialog) => void;
  onStart: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/maintenance/problems" });
  const view = issueView(search);
  const filterValues = filled({ status: view === "ALL" ? undefined : view, taker: search.taker, safety: search.safety, search: search.search });
  const setFilters = ({ status, taker, safety, search: words }: DataTableFilterValues) =>
    void navigate({
      to: "/maintenance/problems",
      replace: true,
      search: filled({
        only: oneOf(["to-plan"], status),
        status: oneOf(issueStatuses, status),
        taker: oneOf(["me", "nobody"], taker),
        safety: oneOf(["critical"], safety),
        search: words,
      }),
    });
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(ISSUE_COLUMNS_OFF);
  const rowSteps = useRowSteps(onAction);
  const filters: DataTableFilter[] = [
    { columnId: "search", type: "search", placeholder: t("maintenance.issues.filters.search") },
    {
      columnId: "status",
      type: "select",
      placeholder: t("maintenance.issues.filters.status"),
      options: ISSUE_VIEWS.map((value) => ({
        value,
        label: value === "to-plan" ? t("maintenance.issues.filters.toPlan") : t(`maintenance.issues.status.${value}`),
      })),
    },
    {
      columnId: "taker",
      type: "select",
      placeholder: t("maintenance.issues.filters.taker"),
      options: [
        { value: "me", label: t("maintenance.issues.filters.mine") },
        { value: "nobody", label: t("maintenance.issues.filters.nobody") },
      ],
    },
    { columnId: "safety", type: "toggle", more: true, label: t("maintenance.issues.filters.safety"), value: "critical" },
  ];
  // `/v1/issues` does the filtering; narrowing the loaded page here would
  // describe the page instead of the workshop. Branch-scoped by the hook.
  const issuesQuery = useIssues(issueViewParams(search));
  const issueColumns = useIssueColumns();
  const print = usePrint();
  const queryClient = useQueryClient();
  const workspaceSlug = useActiveSession()?.workspaceSlug;
  const printBlank = () =>
    print(async (context) =>
      (await problemReportPapers()).blankProblemReport(context, { queryClient, workspaceSlug }),
    );
  const issueRows = issuesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      {issuesQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("maintenance.issues.loadFailed")}
          retryLabel={t("maintenance.retry")}
          onRetry={() => void issuesQuery.refetch()}
        />
      ) : (
        <div>
          <DataTable
            columns={issueColumns}
            data={issueRows}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "description" }}
            onRowClick={(issue) =>
              void navigate({
                to: ".",
                search: (previous: Record<string, unknown>) => ({ ...previous, panel: panelParam({ kind: "issue", id: issue.id }) }),
                resetScroll: false,
              })
            }
            rowActions={(issue) => rowSteps<IssueListItem>({ issue, workOrder: null })}
            filters={filters}
            filterValues={filterValues}
            onFilterChange={setFilters}
            listActions={
              onStart === undefined
                ? []
                : [{ key: "printBlank", label: t("common.printBlank"), icon: Printer, onSelect: printBlank }]
            }
            enableColumnVisibility
            columnVisibility={columnVisibility}
            onColumnVisibilityChange={setColumnVisibility}
            exportAs={{ fileName: t("maintenance.issues.exportFile"), loadAll: () => everyPage(issuesQuery) }}
            loadMore={{
              hasNextPage: issuesQuery.hasNextPage ?? false,
              isFetching: issuesQuery.isFetchingNextPage,
              onLoadMore: () => void issuesQuery.fetchNextPage(),
            }}
            emptyState={
              issuesQuery.isPending ? (
                <LoadingState label={t("maintenance.issues.loading")} />
              ) : Object.keys(filterValues).length > 0 ? (
                <EmptyState
                  icon={<FileWarning className="size-7" aria-hidden />}
                  message={t("maintenance.issues.filteredEmpty")}
                />
              ) : (
                <BranchScopedEmptyState
                  icon={<FileWarning className="size-7" aria-hidden />}
                  message={t("maintenance.issues.branchEmptyHint")}
                  firstRun={{
                    message: t("maintenance.issues.emptyHint"),
                    ...(onStart && { action: { label: label("report-issue"), onClick: onStart } }),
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

/**
 * Maintenance › Work orders: the repairs, in the view the URL names. The
 * filter in force always shows in the toolbar, whichever link set it (#732).
 */
function WorkOrdersTab({
  issues,
  permissions,
  money,
  onAction,
  onStart,
}: {
  issues: readonly IssueListItem[];
  permissions: { manage: boolean; approve: boolean; release: boolean };
  money: WorkOrderMoneyShown;
  onAction: (dialog: MaintenanceDialog) => void;
  onStart: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/maintenance/work-orders" });
  const view = workOrderView(search);
  const filterValues = filled({ status: view === "ALL" ? undefined : view, search: search.search });
  const setFilters = ({ status, search: words }: DataTableFilterValues) =>
    void navigate({
      to: "/maintenance/work-orders",
      replace: true,
      search: filled({
        only: oneOf(["open", "to-approve"], status),
        status: oneOf(workOrderStatuses, status),
        search: words,
      }),
    });
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(WORK_ORDER_COLUMNS_OFF);
  const rowSteps = useRowSteps(onAction);
  const filters: DataTableFilter[] = [
    { columnId: "search", type: "search", placeholder: t("maintenance.workOrders.filters.search") },
    {
      columnId: "status",
      type: "select",
      placeholder: t("maintenance.workOrders.filters.status"),
      options: WORK_ORDER_VIEWS.map((value) => ({
        value,
        label:
          value === "open"
            ? t("maintenance.workOrders.filters.open")
            : value === "to-approve"
              ? t("maintenance.workOrders.filters.toApprove")
              : t(`maintenance.workOrders.status.${value}`),
      })),
    },
  ];
  const workOrdersQuery = useWorkOrders(workOrderListParams(search));
  const workOrderColumns = useWorkOrderColumns(money);
  const workOrders: WorkOrderListItem[] = workOrdersQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      {workOrdersQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("maintenance.workOrders.loadFailed")}
          retryLabel={t("maintenance.retry")}
          onRetry={() => void workOrdersQuery.refetch()}
        />
      ) : (
        <div>
          <DataTable
            columns={workOrderColumns}
            data={workOrders}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "description" }}
            rowActions={(workOrder) => rowSteps<WorkOrderListItem>({ issue: null, workOrder })}
            filters={filters}
            filterValues={filterValues}
            onFilterChange={setFilters}
            enableColumnVisibility
            columnVisibility={columnVisibility}
            onColumnVisibilityChange={setColumnVisibility}
            exportAs={{ fileName: t("maintenance.workOrders.exportFile"), loadAll: () => everyPage(workOrdersQuery) }}
            // The row viewer is where the queue and the story meet: the
            // table stays the scannable list, the sheet tells one row's life.
            rowViewer={{
              title: (row) => row.description,
              description: (row) =>
                t("vehicle.panel.workOrderEyebrow", { ref: recordNumberText(t, "work_order", row.number) }),
              render: (row) => (
                <WorkOrderSheet
                  row={row}
                  issues={[...issues]}
                  permissions={permissions}
                  money={money}
                  onAction={onAction}
                />
              ),
            }}
            // Keyset, never a page count (ADR-0003).
            loadMore={{
              hasNextPage: workOrdersQuery.hasNextPage ?? false,
              isFetching: workOrdersQuery.isFetchingNextPage,
              onLoadMore: () => void workOrdersQuery.fetchNextPage(),
            }}
            emptyState={
              workOrdersQuery.isPending ? (
                <LoadingState label={t("maintenance.workOrders.loading")} />
              ) : Object.keys(filterValues).length > 0 ? (
                <EmptyState
                  icon={<ClipboardList className="size-7" aria-hidden />}
                  message={t("maintenance.workOrders.filteredEmpty")}
                />
              ) : (
                <BranchScopedEmptyState
                  icon={<ClipboardList className="size-7" aria-hidden />}
                  message={t("maintenance.workOrders.branchEmptyHint")}
                  firstRun={{
                    message: t("maintenance.workOrders.emptyHint"),
                    ...(onStart && { action: { label: label("create-work-order"), onClick: onStart } }),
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
