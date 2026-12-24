import type { IssueStatus, WorkOrderStatus } from "@routiq/contracts";
import { Clock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusBadge } from "@/components/status-badge.js";
import { isActiveWorkOrder } from "./status.js";

export interface IssueStatusFacts {
  status: IssueStatus;
  workOrders: readonly { status: WorkOrderStatus }[];
}

/**
 * An open problem that waits for someone to plan its repair is a warning. One
 * already in a work order, or resolved, is normal and reads as plain words; a
 * dismissal is not a failure, so its chip stays neutral.
 */
export function IssueStatusBadge({ issue }: { issue: IssueStatusFacts }) {
  const { t } = useTranslation();
  if (issue.status === "OPEN") {
    return issue.workOrders.some((wo) => isActiveWorkOrder(wo.status)) ? (
      <span className="text-muted-foreground">{t("vehicle.maintenance.inWorkOrder")}</span>
    ) : (
      <StatusBadge tone="warning" icon={Clock}>
        {t("vehicle.maintenance.notPlanned")}
      </StatusBadge>
    );
  }
  if (issue.status === "RESOLVED") {
    return <span className="text-muted-foreground">{t("maintenance.issues.status.RESOLVED")}</span>;
  }
  return <StatusBadge tone="neutral">{t("maintenance.issues.status.DISMISSED")}</StatusBadge>;
}
