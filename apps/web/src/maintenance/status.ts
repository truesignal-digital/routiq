import type { IssueStatus, WorkOrderStatus } from "@routiq/contracts";
import type { UseIssuesParams, UseWorkOrdersParams } from "./useMaintenance.js";

const ACTIVE_WORK_ORDER: readonly WorkOrderStatus[] = ["SUBMITTED", "APPROVED", "COMPLETION_SUBMITTED"];

/** Still moving through the flow; COMPLETED, REJECTED and CANCELLED are done. */
export function isActiveWorkOrder(status: WorkOrderStatus): boolean {
  return ACTIVE_WORK_ORDER.includes(status);
}

/** What the Work orders address asks for. */
export interface WorkOrderSearch {
  status?: WorkOrderStatus | undefined;
  only?: "open" | "to-approve" | undefined;
  search?: string | undefined;
}

export type WorkOrderView = "ALL" | "open" | "to-approve" | Exclude<WorkOrderStatus, "SUBMITTED" | "COMPLETION_SUBMITTED">;

/** The list the address asks for. An order waits for a yes before or after the work: one list for both. */
export function workOrderView({ status, only }: WorkOrderSearch): WorkOrderView {
  if (only !== undefined) return only;
  if (status === "SUBMITTED" || status === "COMPLETION_SUBMITTED") return "to-approve";
  return status ?? "ALL";
}

/** What the loader and the screen both send, so the list is fetched once. */
export function workOrderListParams(search: WorkOrderSearch): UseWorkOrdersParams {
  const view = workOrderView(search);
  const words = searched(search.search);
  if (view === "ALL") return words;
  if (view === "open") return { open: true, ...words };
  if (view === "to-approve") return { toApprove: true, ...words };
  return { status: view, ...words };
}

function searched(search: string | undefined): { search?: string } {
  const words = search?.trim();
  return words ? { search: words } : {};
}

/** What the Problems address asks for. */
export interface IssueSearch {
  status?: IssueStatus | undefined;
  only?: "to-plan" | undefined;
  taker?: "me" | "nobody" | undefined;
  safety?: "critical" | undefined;
  search?: string | undefined;
}

export type IssueView = "ALL" | "to-plan" | IssueStatus;

export function issueView({ status, only }: IssueSearch): IssueView {
  return only ?? status ?? "ALL";
}

/** What the loader and the screen both send, so the list is fetched once. */
export function issueViewParams(search: IssueSearch): UseIssuesParams {
  const view = issueView(search);
  return {
    ...(view === "ALL" ? {} : view === "to-plan" ? { unplanned: true } : { status: view }),
    ...(search.taker === undefined ? {} : { taker: search.taker === "me" ? ("ME" as const) : ("NOBODY" as const) }),
    ...(search.safety === undefined ? {} : { safetyCritical: true }),
    ...searched(search.search),
  };
}
