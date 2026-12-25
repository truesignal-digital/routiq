import type { HistoryActor, IssueOffRoad, IssueStatus, WorkOrderStatus } from "@routiq/contracts";
import { isActiveWorkOrder } from "./status.js";

/**
 * Where a problem and its repair stand (docs/design/consistency/daily-use.md),
 * read off the records alone, so the problem, the repair, the vehicle and the
 * lists cannot disagree.
 */
export type RepairStepKey =
  | "reported"
  | "sentBack"
  | "taken"
  | "authorization"
  | "repairing"
  | "signOff"
  | "repaired"
  | "onTheRoad";

/** How a story that never reaches the road ended. */
export type RepairOutcome = "dismissed" | "refused" | "cancelled";

export interface RepairStepState {
  key: RepairStepKey;
  state: "done" | "now" | "next";
  /** When it was reached, where the record says so. */
  at?: string | null | undefined;
}

export interface RepairFacts {
  /** Null for a repair nobody reported a problem for. */
  problem: {
    /** Left out by the repair's own reads, which know only that the problem exists. */
    status?: IssueStatus | undefined;
    safetyCritical: boolean;
    reportedAt?: string | undefined;
    closedAt?: string | null | undefined;
  } | null;
  /** Its live repair, else the last one; null when none was ever planned. */
  repair: { status: WorkOrderStatus; createdAt?: string | undefined; completedAt?: string | null | undefined } | null;
  takenBy: HistoryActor | null;
  takenAt?: string | null | undefined;
  /** A finished repair that did not hold and is still to be done again. */
  sentBack?: { at?: string | undefined } | null | undefined;
  /** Nobody has taken it up again since it was sent back. */
  unclaimed?: boolean | undefined;
  /** The time off the road the problem caused; null when the vehicle kept driving. */
  offRoad: IssueOffRoad | null;
}

export interface RepairProgress {
  steps: RepairStepState[];
  current: RepairStepKey;
  /** Set when it stopped for good before the end. */
  outcome: RepairOutcome | null;
}

function currentStep({ problem, repair, takenBy, sentBack, unclaimed, offRoad }: RepairFacts): RepairStepKey {
  if (sentBack != null && (unclaimed ?? takenBy === null)) return "sentBack";
  const open = takenBy === null ? "reported" : "taken";
  const finished = offRoad?.until == null ? "repaired" : "onTheRoad";
  if (repair !== null && isActiveWorkOrder(repair.status)) {
    if (repair.status === "SUBMITTED") return "authorization";
    return repair.status === "APPROVED" ? "repairing" : "signOff";
  }
  // A finished repair whose problem stays open left something to do.
  if (problem?.status === "OPEN" || sentBack != null) return open;
  if (repair?.status === "COMPLETED" || problem?.status === "RESOLVED") return finished;
  return open;
}

function outcomeOf({ problem, repair }: RepairFacts): RepairOutcome | null {
  if (problem?.status === "DISMISSED") return "dismissed";
  // While its problem is open, a refused repair is a step back, not the end.
  if (problem?.status !== undefined) return null;
  if (repair?.status === "REJECTED") return "refused";
  return repair?.status === "CANCELLED" ? "cancelled" : null;
}

export function repairProgress(facts: RepairFacts): RepairProgress {
  const current = currentStep(facts);
  const { problem, repair, offRoad } = facts;
  const live =
    repair !== null &&
    (isActiveWorkOrder(repair.status) || (repair.status === "COMPLETED" && facts.sentBack == null));
  // Mended on the spot and closed: no repair was ever opened, so none is drawn.
  const repairless = (current === "repaired" || current === "onTheRoad") && !live;
  const keys: RepairStepKey[] = [];
  // The story starts over from what is still wrong; the first report is history.
  if (facts.sentBack != null) keys.push("sentBack");
  else if (problem !== null) keys.push("reported");
  if (facts.takenBy !== null || !repairless) keys.push("taken");
  if (current === "authorization") keys.push("authorization");
  if (!repairless) keys.push("repairing");
  if (current === "signOff") keys.push("signOff");
  keys.push("repaired");
  if (offRoad !== null) keys.push("onTheRoad");

  const at: Partial<Record<RepairStepKey, string | null | undefined>> = {
    reported: problem?.reportedAt,
    sentBack: facts.sentBack?.at,
    taken: facts.takenAt,
    repairing: live ? repair.createdAt : undefined,
    repaired: (live ? repair.completedAt : undefined) ?? problem?.closedAt,
    onTheRoad: offRoad?.until,
  };
  const now = keys.indexOf(current);
  return {
    current,
    outcome: outcomeOf(facts),
    steps: keys.map((key, index) => ({
      key,
      state: index < now ? "done" : index === now ? "now" : "next",
      ...(index <= now && at[key] != null ? { at: at[key] } : {}),
    })),
  };
}

interface ProblemRow {
  status: IssueStatus;
  safetyCritical: boolean;
  reportedAt: string;
  resolvedAt?: string | null;
  takenBy: HistoryActor | null;
  takenAt: string | null;
  offRoad: IssueOffRoad | null;
  sentBack: { at: string; open: boolean } | null;
  workOrders: readonly { status: WorkOrderStatus }[];
}

/** A problem as its list row, its panel and the inbox carry it. `repair` adds the dates when the caller has them. */
export function problemFacts(
  issue: ProblemRow,
  repair?: { status: WorkOrderStatus; createdAt: string; completedAt: string | null } | null,
): RepairFacts {
  const { workOrders } = issue;
  return {
    problem: {
      status: issue.status,
      safetyCritical: issue.safetyCritical,
      reportedAt: issue.reportedAt,
      closedAt: issue.resolvedAt,
    },
    repair:
      repair ??
      workOrders.find((order) => isActiveWorkOrder(order.status)) ??
      workOrders.find((order) => order.status === "COMPLETED") ??
      workOrders[0] ??
      null,
    takenBy: issue.takenBy,
    takenAt: issue.takenAt,
    sentBack: issue.sentBack?.open === true ? issue.sentBack : null,
    offRoad: issue.offRoad,
  };
}

/** Who is on a repair: whoever took its problem or planned it; null once they let it go. */
export function personOnRepair(workOrder: { takenBy: HistoryActor; issue: { taken: boolean } | null }): HistoryActor | null {
  return workOrder.issue?.taken === false ? null : workOrder.takenBy;
}

/** A repair on its own: its reads name the problem but not whether it is still open. */
export function workOrderFacts(workOrder: {
  status: WorkOrderStatus;
  createdAt: string;
  completedAt: string | null;
  takenBy: HistoryActor;
  sentBack: { at: string; open: boolean } | null;
  issue: { safetyCritical: boolean; offRoad: IssueOffRoad | null; taken: boolean } | null;
}): RepairFacts {
  return {
    problem: workOrder.issue === null ? null : { safetyCritical: workOrder.issue.safetyCritical },
    repair: workOrder,
    takenBy: personOnRepair(workOrder),
    sentBack: workOrder.sentBack?.open === true ? workOrder.sentBack : null,
    unclaimed: workOrder.issue?.taken === false,
    offRoad: workOrder.issue?.offRoad ?? null,
  };
}
