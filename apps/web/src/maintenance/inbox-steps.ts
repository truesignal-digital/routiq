import type { MaintenanceInboxItem, MaintenanceInboxSectionCode, WorkOrderListItem } from "@routiq/contracts";
import { issueSteps, may, workOrderSteps, type RecordSteps } from "../vehicle/flow.js";
import type { PanelRef, Step, Viewer } from "../vehicle/model.js";
import type { MaintenanceDialog, WorkOrderRef } from "./MaintenanceDialogs.js";
import { problemFacts, workOrderFacts, type RepairFacts } from "./repair-progress.js";
import { isActiveWorkOrder } from "./status.js";

/** What the inbox offers on a row, by the same rules as the vehicle's own page. */
export interface InboxSteps {
  /** The one next step, when it is this person's. */
  primary: Step | undefined;
  others: Step[];
}

export function workOrderRefOf(workOrder: WorkOrderListItem): WorkOrderRef {
  return {
    id: workOrder.id,
    number: workOrder.number,
    assetId: workOrder.asset.id,
    status: workOrder.status,
    issueId: workOrder.issue?.id ?? null,
    rowVersion: workOrder.rowVersion,
  };
}

/** Whoever vouched a serious problem gone may not also let the vehicle go; the server refuses it. */
function mayRelease({ issue, workOrder, releaseBlocked }: MaintenanceInboxItem, viewer: Viewer): boolean {
  if (releaseBlocked || viewer.principalType !== "HUMAN" || !may.release(viewer)) return false;
  const vouched = workOrder?.status === "COMPLETED" ? workOrder.completedBy : issue?.closedBy;
  return issue?.safetyCritical !== true || vouched?.principalId !== viewer.principalId;
}

export function inboxSteps(code: MaintenanceInboxSectionCode, item: MaintenanceInboxItem, viewer: Viewer): InboxSteps {
  const { issue, workOrder } = item;
  const onRepair =
    workOrder !== null && (issue === null || isActiveWorkOrder(workOrder.status) || code === "TO_RELEASE" || code === "DONE");
  const steps: RecordSteps = onRepair
    ? workOrderSteps(workOrder, viewer)
    : issue === null
      ? { primary: { kind: "none" }, offered: [] }
      : issueSteps(
          { ...issue, planned: issue.workOrders.some((order) => isActiveWorkOrder(order.status)) },
          viewer,
        );
  const primary: Step | undefined =
    code === "TO_RELEASE"
      ? mayRelease(item, viewer)
        ? { key: "release", record: inboxRecord(item) }
        : undefined
      : steps.primary.kind === "go"
        ? steps.primary.step
        : undefined;
  return {
    primary,
    others: steps.offered
      // A cost is entered from the vehicle, beside the repair's other costs.
      .filter(({ step, lock }) => lock === undefined && step.key !== "add-cost" && step.key !== primary?.key)
      .map(({ step }) => step),
  };
}

/** What the row opens: the repair while there is one to follow, else the problem. */
export function inboxRecord({ issue, workOrder }: MaintenanceInboxItem): PanelRef {
  if (workOrder !== null && (issue === null || isActiveWorkOrder(workOrder.status))) {
    return { kind: "work_order", id: workOrder.id };
  }
  return { kind: "issue", id: (issue ?? workOrder)!.id };
}

export function inboxFacts({ issue, workOrder }: MaintenanceInboxItem): RepairFacts {
  if (issue === null) return workOrderFacts(workOrder!);
  const live = workOrder !== null && (isActiveWorkOrder(workOrder.status) || workOrder.status === "COMPLETED");
  return problemFacts(issue, live ? workOrder : null);
}

/** When it landed where it is now: what "since" counts from, and what is new since the last visit. */
export function inboxSince(code: MaintenanceInboxSectionCode, { issue, workOrder }: MaintenanceInboxItem): string | null {
  switch (code) {
    case "SENT_BACK":
      return issue?.sentBack?.at ?? workOrder?.sentBack?.at ?? null;
    case "NEW":
      return issue?.reportedAt ?? null;
    case "TAKEN":
      return issue?.takenAt ?? null;
    case "UNDER_WAY":
      return workOrder?.createdAt ?? null;
    case "WAITING":
      return (workOrder?.status === "COMPLETION_SUBMITTED" ? workOrder.completedAt : workOrder?.createdAt) ?? null;
    case "TO_RELEASE":
    case "DONE":
      return workOrder?.completedAt ?? issue?.resolvedAt ?? issue?.dismissedAt ?? workOrder?.rejectedAt ?? null;
  }
}

/** The dialog a step opens. A one-tap step opens none. */
export function inboxDialog({ key }: Step, { issue, workOrder }: Pick<MaintenanceInboxItem, "issue" | "workOrder">): MaintenanceDialog {
  if (workOrder !== null) {
    const ref = workOrderRefOf(workOrder);
    switch (key) {
      case "approve-work-order":
        return { kind: "decide-work-order", decision: "approve", workOrder: ref };
      case "reject-work-order":
        return { kind: "decide-work-order", decision: "reject", workOrder: ref };
      case "approve-completion":
        return { kind: "decide-work-order", decision: "approve-completion", workOrder: ref };
      case "reject-completion":
        return { kind: "decide-work-order", decision: "reject-completion", workOrder: ref };
      case "complete-work-order":
        return { kind: "complete", workOrder: ref };
      case "cancel-work-order":
        return { kind: "cancel", workOrder: ref };
      case "report-not-repaired":
        return { kind: "not-repaired", workOrder: ref };
      case "release":
        return { kind: "release", subject: { kind: "work-order", workOrder: ref } };
    }
  }
  if (issue !== null) {
    switch (key) {
      case "create-work-order":
        return { kind: "create-work-order", issue };
      case "resolve-issue":
        return { kind: "decide-issue", decision: "resolve", issue };
      case "dismiss-issue":
        return { kind: "decide-issue", decision: "dismiss", issue };
      case "raise-severity":
        return { kind: "issue-severity", raise: true, issue };
      case "lower-severity":
        return { kind: "issue-severity", raise: false, issue };
      case "release":
        return { kind: "release", subject: { kind: "override", assetId: issue.asset.id, issue } };
    }
  }
  return { kind: "none" };
}
