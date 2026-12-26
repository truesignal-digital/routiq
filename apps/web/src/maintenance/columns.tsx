import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DataTableColumn } from "@/components/data-table.js";
import type { HistoryActor, IssueListItem, WorkOrderListItem } from "@routiq/contracts";
import { ShieldAlert, TriangleAlert } from "lucide-react";
import { StatusBadge } from "@/components/status-badge.js";
import { exportDay } from "@/components/table-export.js";
import { personOnRepair, problemFacts, workOrderFacts } from "./repair-progress.js";
import { PersonMark, RepairStepBadge, useRepairStepText } from "./RepairStatusBadge.js";
import { RefusalReasonLine } from "./WorkOrderRefusal.js";
import { formatDate, formatMoney } from "@/lib/format.js";
import { recordNumberText } from "@/lib/record-number.js";
import { useIssueCategoryLabel } from "./issue-category.js";
import { NotRecorded } from "@/components/not-recorded.js";
import type { WorkOrderMoneyShown } from "./permissions.js";
import { isActiveWorkOrder } from "./status.js";

function AssetCell({
  asset,
  offRoad = false,
}: {
  asset: { assetCode: string; registrationNumber: string | null };
  offRoad?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <span className="flex flex-col">
      <span className="tabular-nums whitespace-nowrap">{asset.assetCode}</span>
      {asset.registrationNumber !== null && (
        <span className="text-xs text-muted-foreground">{asset.registrationNumber}</span>
      )}
      {offRoad && (
        <span className="flex items-center gap-1 text-xs font-medium whitespace-nowrap text-warning-foreground">
          <TriangleAlert className="size-3 shrink-0" aria-hidden />
          {t("maintenance.issues.unavailable")}
        </span>
      )}
    </span>
  );
}

function PersonCell({ person }: { person: HistoryActor | null }) {
  const { t } = useTranslation();
  if (person === null) return <span className="text-muted-foreground">{t("maintenance.issues.filters.nobody")}</span>;
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <PersonMark name={person.displayName} className="size-5 text-[0.6rem]" />
      {person.displayName ?? t("history.actor.unknown")}
    </span>
  );
}

function DayCell({ day, locale }: { day: string | null; locale: string }) {
  if (day === null) return <NotRecorded />;
  return <span className="tabular-nums whitespace-nowrap">{formatDate(day, locale, "short")}</span>;
}

/**
 * The queue's columns. A cost column the reader may not see is left out rather
 * than filled with "Not recorded" (#640): the estimate for every role that
 * reads work-order costs, the actual cost only while FINANCE is on too.
 */
export function useWorkOrderColumns(money: WorkOrderMoneyShown): DataTableColumn<WorkOrderListItem>[] {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { estimate, actual } = money;
  const stepText = useRepairStepText();

  return useMemo(
    () => {
      const columns: DataTableColumn<WorkOrderListItem>[] = [
      {
        id: "description",
        header: t("maintenance.workOrders.columns.description"),
        meta: {
          phone: "title",
          label: t("maintenance.workOrders.columns.description"),
          exportValue: (workOrder) => workOrder.description,
        },
        cell: ({ row }) => (
          <span className="flex items-center gap-1.5 whitespace-normal">
            {row.original.issue?.safetyCritical === true && isActiveWorkOrder(row.original.status) && (
              <ShieldAlert
                className="size-3.5 shrink-0 text-destructive"
                aria-label={t("maintenance.issues.safetyCritical")}
              />
            )}
            <span className="line-clamp-2">{row.original.description}</span>
          </span>
        ),
      },
      {
        id: "reference",
        header: t("maintenance.workOrders.columns.reference"),
        meta: {
          phone: "meta",
          label: t("maintenance.workOrders.columns.reference"),
          exportValue: (workOrder) => recordNumberText(t, "work_order", workOrder.number),
        },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">
            {recordNumberText(t, "work_order", row.original.number)}
          </span>
        ),
      },
      {
        id: "asset",
        header: t("maintenance.workOrders.columns.asset"),
        meta: {
          phone: "meta",
          label: t("maintenance.workOrders.columns.asset"),
          phoneText: (workOrder) => workOrder.asset.assetCode,
          phoneOrder: 0,
          exportValue: (workOrder) => workOrder.asset.assetCode,
        },
        cell: ({ row }) => <AssetCell asset={row.original.asset} />,
      },
      {
        id: "branch",
        header: t("maintenance.workOrders.columns.branch"),
        meta: {
          phone: "hidden",
          label: t("maintenance.workOrders.columns.branch"),
          exportValue: (workOrder) => workOrder.branch.name,
        },
        cell: ({ row }) => row.original.branch.name,
      },
      {
        id: "status",
        header: t("maintenance.workOrders.columns.status"),
        meta: {
          phone: "status",
          label: t("maintenance.workOrders.columns.status"),
          exportValue: (workOrder) => stepText(workOrderFacts(workOrder)),
        },
        cell: ({ row }) => (
          <span className="flex flex-col items-start gap-1">
            <RepairStepBadge facts={workOrderFacts(row.original)} />
            <RefusalReasonLine workOrder={row.original} />
          </span>
        ),
      },
      {
        id: "takenBy",
        header: t("maintenance.workOrders.columns.takenBy"),
        meta: {
          phone: "hidden",
          label: t("maintenance.workOrders.columns.takenBy"),
          exportValue: (workOrder) => personOnRepair(workOrder)?.displayName ?? null,
        },
        cell: ({ row }) => <PersonCell person={personOnRepair(row.original)} />,
      },
      {
        id: "openedAt",
        header: t("maintenance.workOrders.columns.openedAt"),
        meta: {
          phone: "hidden",
          label: t("maintenance.workOrders.columns.openedAt"),
          exportValue: (workOrder) => exportDay(workOrder.createdAt),
        },
        cell: ({ row }) => <DayCell day={row.original.createdAt} locale={locale} />,
      },
      {
        id: "completedAt",
        header: t("maintenance.workOrders.columns.completedAt"),
        meta: {
          phone: "hidden",
          label: t("maintenance.workOrders.columns.completedAt"),
          exportValue: (workOrder) => exportDay(workOrder.completedAt),
        },
        cell: ({ row }) => <DayCell day={row.original.completedAt} locale={locale} />,
      },
      {
        id: "expectedCost",
        header: t("maintenance.workOrders.columns.expectedCost"),
        meta: {
          phone: "value",
          align: "right",
          label: t("maintenance.workOrders.columns.expectedCost"),
          exportValue: (workOrder) => workOrder.expectedCostMinor,
          phoneText: (workOrder) =>
            workOrder.expectedCostMinor === null
              ? null
              : formatMoney(workOrder.expectedCostMinor, {
                  currency: workOrder.currency,
                  locale,
                }),
        },
        cell: ({ row }) =>
          row.original.expectedCostMinor === null ? (
            <NotRecorded />
          ) : (
            <span className="tabular-nums whitespace-nowrap">
              {formatMoney(row.original.expectedCostMinor, {
                currency: row.original.currency,
                locale,
              })}
            </span>
          ),
      },
      {
        id: "actualCost",
        header: t("maintenance.workOrders.columns.actualCost"),
        meta: {
          phone: "hidden",
          align: "right",
          label: t("maintenance.workOrders.columns.actualCost"),
          exportValue: (workOrder) => workOrder.actualCostMinor,
        },
        cell: ({ row }) =>
          row.original.actualCostMinor === null ? (
            isActiveWorkOrder(row.original.status) ? (
              <span className="text-muted-foreground">{t("maintenance.workOrders.notFinished")}</span>
            ) : (
              <NotRecorded />
            )
          ) : (
            <span className="tabular-nums whitespace-nowrap">
              {formatMoney(row.original.actualCostMinor, {
                currency: row.original.currency,
                locale,
              })}
            </span>
          ),
      },
    ];
      return columns.filter(
        (column) => (column.id !== "expectedCost" || estimate) && (column.id !== "actualCost" || actual),
      );
    },
    [locale, t, stepText, estimate, actual],
  );
}

/** The problem's own level. Whether the vehicle is stopped, for this or another problem, stands with the vehicle. */
function NotSafeMark() {
  const { t } = useTranslation();
  return (
    <StatusBadge tone="danger" icon={ShieldAlert}>
      {t("maintenance.issues.safetyCritical")}
    </StatusBadge>
  );
}

const isOffRoad = (issue: IssueListItem) => issue.status === "OPEN" && issue.assetUnavailable;

export function useIssueColumns(): DataTableColumn<IssueListItem>[] {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const categoryLabel = useIssueCategoryLabel();
  const stepText = useRepairStepText();

  return useMemo(
    () => {
      const orderNumbers = (issue: IssueListItem) =>
        issue.workOrders.map((workOrder) => recordNumberText(t, "work_order", workOrder.number)).join(", ");
      return [
      {
        id: "description",
        header: t("maintenance.issues.columns.description"),
        meta: {
          phone: "title",
          label: t("maintenance.issues.columns.description"),
          phoneText: (issue) => issue.description,
          exportValue: (issue) => issue.description,
        },
        cell: ({ row }) => <span className="line-clamp-2 whitespace-normal">{row.original.description}</span>,
      },
      {
        id: "reference",
        header: t("maintenance.issues.columns.reference"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.reference"),
          exportValue: (issue) => recordNumberText(t, "issue", issue.number),
        },
        cell: ({ row }) => (
          <span className="tabular-nums whitespace-nowrap">
            {recordNumberText(t, "issue", row.original.number)}
          </span>
        ),
      },
      {
        id: "asset",
        header: t("maintenance.issues.columns.asset"),
        meta: {
          phone: "meta",
          label: t("maintenance.issues.columns.asset"),
          phoneText: (issue) =>
            isOffRoad(issue)
              ? t("maintenance.issues.assetOffRoad", { asset: issue.asset.assetCode })
              : issue.asset.assetCode,
          exportValue: (issue) => issue.asset.assetCode,
        },
        cell: ({ row }) => <AssetCell asset={row.original.asset} offRoad={isOffRoad(row.original)} />,
      },
      {
        id: "safety",
        header: t("maintenance.issues.columns.safety"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.safety"),
          exportValue: (issue) =>
            issue.status !== "OPEN"
              ? null
              : t(issue.safetyCritical ? "maintenance.issues.safetyCritical" : "maintenance.issues.canDrive"),
        },
        cell: ({ row }) => {
          const { status, safetyCritical } = row.original;
          if (status !== "OPEN") return null;
          return safetyCritical ? (
            <NotSafeMark />
          ) : (
            <span className="text-muted-foreground">
              {t("maintenance.issues.canDrive")}
            </span>
          );
        },
      },
      {
        id: "status",
        header: t("maintenance.issues.columns.status"),
        meta: {
          phone: "status",
          label: t("maintenance.issues.columns.status"),
          exportValue: (issue) => stepText(problemFacts(issue)),
        },
        cell: ({ row }) => {
          const closingWords =
            row.original.status === "DISMISSED"
              ? row.original.dismissReason
              : row.original.resolutionNote;
          return (
            <span className="flex flex-col items-start gap-1">
              <RepairStepBadge facts={problemFacts(row.original)} />
              {/* A phone row's title is one cut line, so the mark goes here. */}
              {row.original.status === "OPEN" && row.original.safetyCritical && (
                <span className="sm:hidden">
                  <NotSafeMark />
                </span>
              )}
              {row.original.status !== "OPEN" && closingWords !== null && (
                <span className="line-clamp-2 max-w-64 text-xs whitespace-normal text-muted-foreground">{closingWords}</span>
              )}
            </span>
          );
        },
      },
      {
        id: "takenBy",
        header: t("maintenance.issues.columns.takenBy"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.takenBy"),
          exportValue: (issue) => issue.takenBy?.displayName ?? null,
        },
        cell: ({ row }) => <PersonCell person={row.original.takenBy} />,
      },
      {
        id: "category",
        header: t("maintenance.issues.columns.category"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.category"),
          exportValue: (issue) => categoryLabel(issue.category) ?? null,
        },
        cell: ({ row }) => categoryLabel(row.original.category) ?? <NotRecorded />,
      },
      {
        id: "reportedAt",
        header: t("maintenance.issues.columns.reportedAt"),
        meta: {
          phone: "meta",
          label: t("maintenance.issues.columns.reportedAt"),
          exportValue: (issue) => exportDay(issue.reportedAt),
        },
        cell: ({ row }) => <DayCell day={row.original.reportedAt} locale={locale} />,
      },
      {
        id: "reportedBy",
        header: t("maintenance.issues.columns.reportedBy"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.reportedBy"),
          exportValue: (issue) => issue.reportedBy.displayName,
        },
        cell: ({ row }) => row.original.reportedBy.displayName ?? t("history.actor.unknown"),
      },
      {
        id: "branch",
        header: t("maintenance.issues.columns.branch"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.branch"),
          exportValue: (issue) => issue.branch.name,
        },
        cell: ({ row }) => row.original.branch.name,
      },
      {
        id: "workOrders",
        header: t("maintenance.issues.columns.workOrders"),
        meta: {
          phone: "hidden",
          label: t("maintenance.issues.columns.workOrders"),
          exportValue: (issue) => orderNumbers(issue) || null,
        },
        cell: ({ row }) =>
          row.original.workOrders.length === 0 ? (
            <span className="text-muted-foreground">
              {t("maintenance.issues.noWorkOrder")}
            </span>
          ) : (
            <span className="tabular-nums">
              {orderNumbers(row.original)}
            </span>
          ),
      },
    ];
    },
    [categoryLabel, locale, stepText, t],
  );
}
