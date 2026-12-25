import { useState } from "react";
import { useMatches, useNavigate, useSearch } from "@tanstack/react-router";
import {
  CircleCheck,
  CircleSlash,
  ClipboardList,
  FileWarning,
  ShieldAlert,
  ShieldOff,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { IssueListItem, WorkOrderListItem } from "@routiq/contracts";
import { issueStatuses } from "@routiq/contracts";
import { DataTable, type DataTableRowAction } from "@/components/data-table";
import { FilterChips } from "@/components/filter-chips";
import { ModulePage, type ModulePageTab } from "@/components/module-page.js";
import { EmptyState, ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useMeContext } from "@/auth/me.js";
import { useCommandLabel } from "@/commands/labels.js";
import { useIssueColumns, useWorkOrderColumns } from "@/maintenance/columns.js";
import { recordNumberText } from "@/lib/record-number.js";
import {
  CancelWorkOrderDialog,
  CompleteWorkOrderDialog,
  CreateWorkOrderDialog,
  IssueDecisionDialog,
  IssueSeverityDialog,
  ReleaseAssetDialog,
  ReportIssueDialog,
  WorkOrderDecisionDialog,
  type MaintenanceDialog,
} from "@/maintenance/MaintenanceDialogs.js";
import {
  canApproveWorkOrders,
  canDismissIssues,
  canLowerIssueSeverity,
  canManageWorkOrders,
  canRaiseIssueSeverity,
  canReleaseAssets,
  canReportIssues,
  canResolveIssues,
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
import { WorkOrderSheet } from "@/maintenance/WorkOrderSheet.js";
import { BranchScopedEmptyState, BranchScopeLine } from "@/shell/BranchScopeNotices.js";

const WORK_ORDER_FILTERS: readonly WorkOrderView[] = ["ALL", "open", "to-approve", "COMPLETED"];
const ISSUE_FILTERS: readonly IssueView[] = ["ALL", "to-plan", ...issueStatuses];
/**
 * A list's own filter, as chips rather than a select: a handful of views
 * that an operator switches between constantly, and the chip row says
 * which one is in force without being opened. No counts — a keyset read never
 * learns how many rows sit behind the cursor (ADR-0003), so a number here could
 * only be a count of the loaded page pretending to be a total.
 */
function StatusChips<S extends string>({
  filters,
  value,
  label,
  labelFor,
  onChange,
}: {
  filters: readonly (S | "ALL")[];
  value: S | "ALL";
  label: string;
  labelFor: (status: S) => string;
  onChange: (status: S | "ALL") => void;
}) {
  const { t } = useTranslation();

  return (
    <FilterChips
      layout="wrap"
      label={label}
      value={value}
      onChange={onChange}
      options={filters.map((status) => ({
        key: status,
        label: status === "ALL" ? t("maintenance.filters.all") : labelFor(status),
      }))}
    />
  );
}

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

  const permissions = {
    manage: canManageWorkOrders(me?.role, me?.enabledModules),
    approve: canApproveWorkOrders(me?.role, me?.enabledModules),
    release: canReleaseAssets(me?.role, me?.enabledModules),
  };
  const canReport = canReportIssues(me?.role, me?.enabledModules);
  const canResolve = canResolveIssues(me?.role, me?.enabledModules);
  const canDismiss = canDismissIssues(me?.role, me?.enabledModules);
  const canRaise = canRaiseIssueSeverity(me?.role, me?.enabledModules);
  const canLower = canLowerIssueSeverity(me?.role, me?.enabledModules);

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

  function issueActions(issue: IssueListItem): DataTableRowAction<IssueListItem>[] {
    if (issue.status !== "OPEN") return [];
    const actions: DataTableRowAction<IssueListItem>[] = [];
    if (permissions.manage) {
      actions.push({
        key: "create-work-order",
        label: label({ command: "create-work-order", intent: "plan" }),
        icon: ClipboardList,
        onSelect: () => setDialog({ kind: "create-work-order", issue }),
      });
    }
    if (canResolve) {
      actions.push({
        key: "resolve",
        label: label("resolve-issue"),
        icon: CircleCheck,
        onSelect: () => setDialog({ kind: "decide-issue", decision: "resolve", issue }),
      });
    }
    if (canDismiss) {
      actions.push({
        key: "dismiss",
        label: label("dismiss-issue"),
        icon: CircleSlash,
        destructive: true,
        onSelect: () => setDialog({ kind: "decide-issue", decision: "dismiss", issue }),
      });
    }
    if (!issue.safetyCritical && canRaise) {
      actions.push({
        key: "raise-severity",
        label: label("change-issue-severity"),
        icon: ShieldAlert,
        onSelect: () => setDialog({ kind: "issue-severity", raise: true, issue }),
      });
    }
    if (issue.safetyCritical && canLower) {
      actions.push({
        key: "lower-severity",
        label: label({ command: "change-issue-severity", intent: "lower" }),
        icon: ShieldOff,
        destructive: true,
        onSelect: () => setDialog({ kind: "issue-severity", raise: false, issue }),
      });
    }
    return actions;
  }

  return (
    <ModulePage
      title={t("maintenance.title")}
      tabsLabel={t("maintenance.page.tabs.label")}
      tabs={tabs}
      active={tab}
      action={
        start && (
          <Button type="button" onClick={start}>
            <StartIcon className="size-4" aria-hidden />
            {label(startsWorkOrder ? "create-work-order" : "report-issue")}
          </Button>
        )
      }
    >
      {tab === "overview" && <MaintenanceOverview />}
      {tab === "problems" && <ProblemsTab issueActions={issueActions} onStart={startReport} />}
      {tab === "work-orders" && (
        <WorkOrdersTab
          issues={issues}
          permissions={permissions}
          money={money}
          onAction={setDialog}
          onStart={startWorkOrder}
        />
      )}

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
        <ReleaseAssetDialog workOrder={dialog.workOrder} onDismiss={dismiss} />
      )}
    </ModulePage>
  );
}

/**
 * Maintenance › Problems: the signalements, in the view the URL names, where
 * the Overview's tile puts the ones to plan. A row opens the problem on
 * its vehicle, where its whole story reads.
 */
function ProblemsTab({
  issueActions,
  onStart,
}: {
  issueActions: (issue: IssueListItem) => DataTableRowAction<IssueListItem>[];
  onStart: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const label = useCommandLabel();
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/maintenance/problems" });
  const view = issueView(search);
  const setView = (next: IssueView) =>
    void navigate({
      to: "/maintenance/problems",
      replace: true,
      search: next === "ALL" ? {} : next === "to-plan" ? { only: next } : { status: next },
    });
  // `/v1/issues` does the filtering; narrowing the loaded page here would
  // describe the page instead of the workshop. Branch-scoped by the hook.
  const issuesQuery = useIssues(issueViewParams(search));
  const issueColumns = useIssueColumns();
  const issueRows = issuesQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusChips
          filters={ISSUE_FILTERS}
          value={view}
          label={t("maintenance.issues.filters.status")}
          labelFor={(filter) =>
            filter === "to-plan" ? t("maintenance.issues.filters.toPlan") : t(`maintenance.issues.status.${filter}`)
          }
          onChange={setView}
        />
        <BranchScopeLine
          className="ms-auto"
          count={issuesQuery.isPending ? undefined : issueRows.length}
          hasMore={issuesQuery.hasNextPage ?? false}
        />
      </div>

      {issuesQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("maintenance.issues.loadFailed")}
          retryLabel={t("maintenance.retry")}
          onRetry={() => void issuesQuery.refetch()}
        />
      ) : (
        <div className="mt-4">
          <DataTable
            columns={issueColumns}
            data={issueRows}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "description" }}
            onRowClick={(issue) =>
              void navigate({
                to: "/assets/$assetId/maintenance",
                params: { assetId: issue.asset.id },
                search: { panel: `issue:${issue.id}` },
              })
            }
            rowActions={issueActions}
            loadMore={{
              hasNextPage: issuesQuery.hasNextPage ?? false,
              isFetching: issuesQuery.isFetchingNextPage,
              onLoadMore: () => void issuesQuery.fetchNextPage(),
            }}
            emptyState={
              issuesQuery.isPending ? (
                <LoadingState label={t("maintenance.issues.loading")} />
              ) : view !== "ALL" ? (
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
 * Maintenance › Work orders: the queue, in the view the URL names. A link to a
 * status that has no chip of its own (refused, cancelled) adds one, so the
 * filter in force always shows.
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
  const setView = (next: WorkOrderView) =>
    void navigate({
      to: "/maintenance/work-orders",
      replace: true,
      search: next === "ALL" ? {} : next === "open" || next === "to-approve" ? { only: next } : { status: next },
    });
  const workOrdersQuery = useWorkOrders(workOrderListParams(search));
  const workOrderColumns = useWorkOrderColumns(money);
  const workOrders: WorkOrderListItem[] = workOrdersQuery.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusChips
          filters={WORK_ORDER_FILTERS.includes(view) ? WORK_ORDER_FILTERS : [...WORK_ORDER_FILTERS, view]}
          value={view}
          label={t("maintenance.workOrders.filters.status")}
          labelFor={(filter) =>
            filter === "open"
              ? t("maintenance.workOrders.filters.open")
              : filter === "to-approve"
                ? t("maintenance.workOrders.filters.toApprove")
                : t(`maintenance.workOrders.status.${filter}`)
          }
          onChange={setView}
        />
        <BranchScopeLine
          className="ms-auto"
          count={workOrdersQuery.isPending ? undefined : workOrders.length}
          hasMore={workOrdersQuery.hasNextPage ?? false}
        />
      </div>

      {workOrdersQuery.isError ? (
        <ErrorState
          className="mt-6"
          message={t("maintenance.workOrders.loadFailed")}
          retryLabel={t("maintenance.retry")}
          onRetry={() => void workOrdersQuery.refetch()}
        />
      ) : (
        <div className="mt-4">
          <DataTable
            columns={workOrderColumns}
            data={workOrders}
            getRowId={(row) => row.id}
            primaryColumn={{ columnId: "description" }}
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
              ) : view !== "ALL" ? (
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
