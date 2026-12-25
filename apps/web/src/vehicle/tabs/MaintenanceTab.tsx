import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, ShieldAlert, TriangleAlert, Wrench } from "lucide-react";
import type { IssueListItem, WorkOrderListItem } from "@routiq/contracts";
import { ErrorState, LoadingState } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDate, formatMoney, formatRelativeTime } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import { useIssues, useWorkOrders } from "@/maintenance/useMaintenance.js";
import { useRepairStepText } from "@/next-step/useRepairStep.js";
import { ALL_BRANCHES } from "@/shell/branch-context.js";
import { useVehicle } from "../context.js";
import { STEP_ICONS, oneTapAction } from "../steps.js";
import { groundingFacts, isActiveWorkOrder, issueSteps, workOrderSteps } from "../flow.js";
import { RecordNumber, RecordText } from "@/components/record-number";
import { recordNumberText } from "@/lib/record-number.js";
import { RecordRow, RowIcon, RowMenu, SafetyMark, Sep, SubHead, TabAction, TabEmpty, TabHeader, useStepLabel } from "../parts.js";
import { personOnRepair, problemFacts, workOrderFacts } from "@/maintenance/repair-progress.js";
import { RepairStepBadge } from "@/maintenance/RepairStatusBadge.js";
import { useTakeIssue } from "../useTakeIssue.js";
import { RefusalReasonLine } from "@/maintenance/WorkOrderRefusal.js";
import { useIssueCategoryLabel } from "@/maintenance/issue-category.js";

/**
 * Problems reported on this vehicle and the work orders that fix them. With
 * the module off the workspace never opens this tab (its manifest owns it).
 */
export function MaintenanceTab() {
  const { t } = useTranslation();
  const { asset, viewer, panel } = useVehicle();
  const stepLabel = useStepLabel();
  const NotRepairedIcon = STEP_ICONS["report-not-repaired"];
  const [showDone, setShowDone] = useState(false);
  // The vehicle's page never narrows to the shell's agency.
  const workOrdersQuery = useWorkOrders({ assetId: asset.id, branchId: ALL_BRANCHES });
  const issuesQuery = useIssues({ assetId: asset.id, branchId: ALL_BRANCHES });

  if (workOrdersQuery.isPending || issuesQuery.isPending) {
    return <LoadingState label={t("vehicle.maintenance.loading")} />;
  }
  if (workOrdersQuery.isError || issuesQuery.isError) {
    return (
      <ErrorState
        message={t("vehicle.maintenance.loadFailed")}
        retryLabel={t("vehicle.panel.retry")}
        onRetry={() => {
          void workOrdersQuery.refetch();
          void issuesQuery.refetch();
        }}
      />
    );
  }

  const workOrders = workOrdersQuery.data.pages.flatMap((page) => page.items);
  const issues = issuesQuery.data.pages.flatMap((page) => page.items);
  const planned = (issue: IssueListItem) => issue.workOrders.some((wo) => isActiveWorkOrder(wo.status));
  // The driver's one word on a repair (#764), beside the repair it is about.
  const finished =
    viewer.role === "DRIVER"
      ? workOrders.find((wo) =>
          workOrderSteps(wo, viewer).offered.some(({ step }) => step.key === "report-not-repaired"),
        )
      : undefined;
  const active = workOrders.filter((wo) => isActiveWorkOrder(wo.status) && wo !== finished);
  const unplanned = issues.filter((issue) => issue.status === "OPEN" && !planned(issue));
  const doneOrders = workOrders.filter((wo) => !isActiveWorkOrder(wo.status) && wo !== finished);
  const doneIssues = issues.filter((issue) => issue.status !== "OPEN");
  const nothingToShow = active.length === 0 && unplanned.length === 0 && finished === undefined;

  return (
    <div className="space-y-7">
      <TabHeader
        title={t("vehicle.maintenance.title")}
        action={nothingToShow ? undefined : <TabAction actionKey="report-issue" />}
      />

      {nothingToShow && (
        <TabEmpty
          icon={<Wrench className="size-6" aria-hidden />}
          message={t("vehicle.maintenance.empty")}
          actionKey="report-issue"
        />
      )}

      {finished !== undefined && (
        <section>
          <SubHead title={t("vehicle.maintenance.lastRepair")} />
          <Card className="gap-0 py-0">
            <ul>
              <WorkOrderRow wo={finished} />
            </ul>
          </Card>
          <Button
            variant="outline"
            className="mt-3"
            onClick={() =>
              panel.openStep({ key: "report-not-repaired", record: { kind: "work_order", id: finished.id } })
            }
          >
            <NotRepairedIcon aria-hidden />
            {stepLabel({ key: "report-not-repaired" })}
          </Button>
        </section>
      )}

      {active.length > 0 && (
        <section>
          <SubHead title={t("vehicle.maintenance.workOrders")} count={active.length} />
          <Card className="gap-0 py-0">
            <ul className="divide-y">
              {active.map((wo) => (
                <WorkOrderRow key={wo.id} wo={wo} />
              ))}
            </ul>
          </Card>
        </section>
      )}

      {unplanned.length > 0 && (
        <section>
          <SubHead title={t("vehicle.maintenance.newProblems")} count={unplanned.length} />
          <Card className="gap-0 py-0">
            <ul className="divide-y">
              {unplanned.map((issue) => (
                <IssueRow key={issue.id} issue={issue} />
              ))}
            </ul>
          </Card>
        </section>
      )}

      {(doneOrders.length > 0 || doneIssues.length > 0) && (
        <section>
          <button
            type="button"
            onClick={() => setShowDone((open) => !open)}
            aria-expanded={showDone}
            className="flex w-full items-center gap-2 rounded-md py-1 text-left text-sm font-semibold hover:text-foreground/80"
          >
            <ChevronRight className={cn("size-4 transition-transform", showDone && "rotate-90")} aria-hidden />
            {t("vehicle.maintenance.done")}
            <span className="font-normal text-muted-foreground">
              {t("vehicle.maintenance.doneSummary", {
                workOrders: doneOrders.length,
                problems: doneIssues.length,
              })}
            </span>
          </button>
          {showDone && (
            <Card className="mt-3 gap-0 py-0">
              <ul className="divide-y">
                {doneOrders.map((wo) => (
                  <WorkOrderRow key={wo.id} wo={wo} />
                ))}
                {doneIssues.map((issue) => (
                  <IssueRow key={issue.id} issue={issue} />
                ))}
              </ul>
            </Card>
          )}
        </section>
      )}
    </div>
  );
}

function WorkOrderRow({ wo }: { wo: WorkOrderListItem }) {
  const { t, i18n } = useTranslation();
  const { asset, viewer, panel, gates } = useVehicle();
  const locale = i18n.language;
  const active = isActiveWorkOrder(wo.status);
  const steps = workOrderSteps(wo, viewer, groundingFacts(asset));
  const go = steps.primary.kind === "go";
  // A manager may finish a repair the workshop is doing: the row names the workshop, as the vehicle's status does.
  const whoRepairs = useRepairStepText(go && wo.status === "APPROVED" ? "completion" : null, {
    assetId: asset.id,
    takenBy: personOnRepair(wo),
  });
  const safety = wo.issue?.safetyCritical === true;
  const issueRef = wo.issue === null ? "" : recordNumberText(t, "issue", wo.issue.number);
  const money = (minor: number) => formatMoney(minor, { currency: wo.currency, locale });
  const over =
    wo.actualCostMinor !== null && wo.expectedCostMinor !== null && wo.expectedCostMinor > 0 &&
    wo.actualCostMinor > wo.expectedCostMinor;
  // A close that recorded nothing says why, the way the order's panel does; never a derived 0.
  const closedWithoutCost =
    wo.actualCostMinor === 0
      ? wo.costOutcome === "INVOICE_PENDING"
        ? t("vehicle.panel.invoicePending")
        : wo.costOutcome === "NO_COST"
          ? t("vehicle.panel.noCost")
          : null
      : null;
  const offered = [
    ...steps.offered.filter((s) => s.lock === undefined),
    ...(steps.primary.kind === "locked" ? [{ step: steps.primary.step, lock: steps.primary.lock }] : []),
  ];

  return (
    <RecordRow
      icon={<RowIcon icon={Wrench} tone={active && safety ? "danger" : active ? "info" : "neutral"} />}
      title={wo.description}
      muted={!active}
      detail={
        <span className="flex flex-wrap items-center gap-x-1.5">
          <RecordNumber>{recordNumberText(t, "work_order", wo.number)}</RecordNumber>
          {wo.issue !== null && (
            <>
              <Sep />
              <span>
                <RecordText
                  text={t("vehicle.maintenance.fromProblem", { ref: issueRef })}
                  numbers={[issueRef]}
                />
              </span>
            </>
          )}
          {active && safety && (
            <>
              <Sep />
              <SafetyMark />
            </>
          )}
        </span>
      }
      status={
        <span className="flex flex-col items-start gap-1">
          <RepairStepBadge facts={workOrderFacts(wo)} />
          <RefusalReasonLine workOrder={wo} />
          {go && (
            <span className="text-xs font-medium text-foreground">{whoRepairs ?? t("vehicle.maintenance.nextStepYours")}</span>
          )}
        </span>
      }
      aside={
        <>
          {/* Without work-order costs (#390) the amounts never came: no line,
              rather than a "No estimate" that would not be true. With FINANCE
              off the estimate alone is the workshop's to show (#640). */}
          {gates.workOrderEstimate && !gates.workOrderCosts && (
            <div className={cn(!active && "text-muted-foreground")}>
              {wo.expectedCostMinor !== null
                ? t("vehicle.maintenance.planned", { amount: money(wo.expectedCostMinor) })
                : t("vehicle.maintenance.noEstimate")}
            </div>
          )}
          {gates.workOrderCosts && (
            <div className={cn(!active && "text-muted-foreground")}>
              {closedWithoutCost !== null
                ? closedWithoutCost
                : wo.actualCostMinor !== null
                  ? money(wo.actualCostMinor)
                  : wo.expectedCostMinor !== null
                    ? t("vehicle.maintenance.planned", { amount: money(wo.expectedCostMinor) })
                    : t("vehicle.maintenance.noEstimate")}
              {over && wo.expectedCostMinor !== null && wo.actualCostMinor !== null && (
                <span className="ml-1 text-xs font-medium text-warning-foreground">
                  {t("vehicle.maintenance.overBudget", {
                    percent: Math.round(((wo.actualCostMinor - wo.expectedCostMinor) / wo.expectedCostMinor) * 100),
                  })}
                </span>
              )}
              {wo.costToCome !== null && (
                <span className="ml-1 text-xs font-medium text-warning-foreground">
                  {t("vehicle.maintenance.costToCome")}
                </span>
              )}
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            {wo.completedAt !== null
              ? t("vehicle.maintenance.doneOn", { date: formatDate(wo.completedAt, locale) })
              : wo.cancelledAt !== null
                ? t("vehicle.maintenance.cancelledOn", { date: formatDate(wo.cancelledAt, locale) })
                : wo.rejectedAt !== null
                  ? t("vehicle.maintenance.refusedOn", { date: formatDate(wo.rejectedAt, locale) })
                  : t("vehicle.maintenance.openedOn", { date: formatDate(wo.createdAt, locale) })}
          </div>
        </>
      }
      menu={
        <RowMenu
          label={t("vehicle.panel.workOrderTitle", { ref: recordNumberText(t, "work_order", wo.number) })}
          steps={offered}
          onStep={panel.openStep}
        />
      }
      onOpen={() => panel.openRecord({ kind: "work_order", id: wo.id })}
    />
  );
}

function IssueRow({ issue }: { issue: IssueListItem }) {
  const { t, i18n } = useTranslation();
  const { asset, viewer, panel } = useVehicle();
  const { take } = useTakeIssue();
  const categoryLabel = useIssueCategoryLabel();
  const locale = i18n.language;
  const open = issue.status === "OPEN";
  const planned = issue.workOrders.some((wo) => isActiveWorkOrder(wo.status));
  const steps = issueSteps(
    { id: issue.id, status: issue.status, safetyCritical: issue.safetyCritical, planned, takenBy: issue.takenBy },
    viewer,
    groundingFacts(asset),
  );
  const category = categoryLabel(issue.category);

  return (
    <RecordRow
      icon={
        <RowIcon
          icon={issue.safetyCritical && open ? ShieldAlert : TriangleAlert}
          tone={!open ? "neutral" : issue.safetyCritical ? "danger" : "warning"}
        />
      }
      title={issue.description}
      muted={!open}
      detail={
        <span className="flex flex-wrap items-center gap-x-1.5">
          <RecordNumber>{recordNumberText(t, "issue", issue.number)}</RecordNumber>
          {category !== null && (
            <>
              <Sep />
              <span>{category}</span>
            </>
          )}
          {open && issue.safetyCritical && (
            <>
              <Sep />
              <SafetyMark />
            </>
          )}
        </span>
      }
      status={<RepairStepBadge facts={problemFacts(issue)} />}
      aside={
        <>
          <div className={cn(!open && "text-muted-foreground")}>{formatDate(issue.reportedAt, locale)}</div>
          <div className="text-xs text-muted-foreground">
            {open ? formatRelativeTime(issue.reportedAt, locale) : t("vehicle.maintenance.reported")}
          </div>
        </>
      }
      menu={
        <RowMenu
          label={t("vehicle.panel.issueTitle", { ref: recordNumberText(t, "issue", issue.number) })}
          steps={steps.offered}
          onStep={(step) => {
            const tap = oneTapAction(step.key);
            if (tap === undefined) panel.openStep(step);
            else void take({ id: issue.id, rowVersion: issue.rowVersion, assetId: asset.id }, tap);
          }}
        />
      }
      onOpen={() => panel.openRecord({ kind: "issue", id: issue.id })}
    />
  );
}
