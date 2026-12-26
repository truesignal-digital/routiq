import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert, TriangleAlert, UserRound } from "lucide-react";
import type {
  IssueListItem,
  WorkOrderChronologieEvent,
  WorkOrderCostLine,
  WorkOrderDetail,
  WorkOrderListItem,
  WorkOrderPendingCostLine,
  WorkOrderRefusedCostLine,
} from "@routiq/contracts";
import { ErrorState, LoadingState } from "@/components/page";
import { HistoryLines } from "@/history/HistoryLines.js";
import { RecordFileRow } from "@/components/record-file-row.js";
import { StatusBadge } from "@/components/status-badge.js";
import { EntryStatusBadge } from "@/finance/EntryStatusBadge.js";
import { aboutText } from "@/finance/payments/PaymentForm.js";
import { SettlementBlock } from "@/finance/payments/SettlementBlock.js";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format.js";
import { PrintButton } from "@/print/PrintButton.js";
import { cn } from "@/lib/utils";
import type {
  MaintenanceDialog,
  WorkOrderDecision,
  WorkOrderRef,
} from "./MaintenanceDialogs.js";
import type { WorkOrderMoneyShown } from "./permissions.js";
import { StillUnderWarrantyNote } from "../assets/warranties/StillUnderWarrantyNote.js";
import { useMeContext } from "../auth/me.js";
import { useWorkOrder } from "./useMaintenance.js";
import { useRepairStepText, type RepairStage } from "../next-step/useRepairStep.js";
import { WorkOrderRefusal } from "./WorkOrderRefusal.js";
import { workOrderRefOf } from "./inbox-steps.js";
import { problemFacts, workOrderFacts } from "./repair-progress.js";
import { RepairStepBadge } from "./RepairStatusBadge.js";
import { RepairSteps } from "./RepairSteps.js";
import { SentBackNote } from "./SentBackNote.js";
import { isActiveWorkOrder } from "./status.js";
import { useCommandLabel } from "../commands/labels.js";
import { NotRecorded } from "@/components/not-recorded.js";
import { workOrderPapers } from "./papers.js";

const STAGE_OF: Partial<Record<WorkOrderListItem["status"], RepairStage>> = {
  SUBMITTED: "authorization",
  APPROVED: "completion",
  COMPLETION_SUBMITTED: "signOff",
};

export interface WorkOrderSheetPermissions {
  manage: boolean;
  approve: boolean;
  release: boolean;
}

function Facts({ facts }: { facts: ReadonlyArray<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The work order's (or problem's) life, oldest first, straight off the audit
 * trail, on the same timeline as every other record's history: a decision's
 * note shows under the decision.
 */
export function Chronologie({
  events,
}: {
  events: readonly WorkOrderChronologieEvent[];
}) {
  const { t } = useTranslation();

  if (events.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("maintenance.detail.chronologieEmpty")}
      </p>
    );
  }

  return (
    <HistoryLines
      headings="never"
      // Recorded, not happened: a problem's report time can be earlier (#396).
      timeLabel={(date) => t("maintenance.detail.recordedAt", { date })}
      lines={events.map((event) => ({ ...event, eventType: event.kind }))}
    />
  );
}

/**
 * The receipts behind the costs, each once: a close links its photos to every
 * expense it records, so a line cannot say which one is its own.
 */
function CostReceipts({ lines }: { lines: readonly Pick<WorkOrderCostLine, "entryId" | "files">[] }) {
  const { t } = useTranslation();
  const receipts = new Map(
    lines.flatMap(({ entryId, files = [] }) => files.map((file) => [file.artifactId, { entryId, file }] as const)),
  );
  if (receipts.size === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-xs text-muted-foreground">{t("finance.entries.detail.evidence.SUPPLIED")}</p>
      <ul>
        {[...receipts.values()].map(({ entryId, file }) => (
          <RecordFileRow
            key={file.artifactId}
            name={file.originalFileName ?? file.mimeType}
            mimeType={file.mimeType}
            downloadPath={`/v1/finance/entries/${entryId}/evidence/${file.artifactId}/download-url`}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * Labour and parts booked against this repair, each line with its entry's
 * status, so a line awaiting review reads as such. `otherBranchesMinor` adds
 * one line for what was booked in branches the reader cannot see (#643): an
 * amount, never those lines' details. A refused line says who refused it and
 * why: a technician can read that nowhere else.
 */
export function CostLines({
  lines,
  otherBranchesMinor = 0,
  currency,
  locale,
}: {
  lines: readonly (WorkOrderCostLine | WorkOrderPendingCostLine | WorkOrderRefusedCostLine)[];
  otherBranchesMinor?: number;
  currency: string;
  locale: string;
}) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col gap-2">
      {lines.map((line) => (
        <li
          key={line.postingId}
          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-md bg-foreground/[0.035] px-3 py-2"
        >
          <span className="flex min-w-0 flex-col">
            <span className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums text-xs">{line.entryNumber}</span>
              <EntryStatusBadge status={line.entryStatus} />
            </span>
            <span className="text-xs text-muted-foreground">
              {line.description ?? formatDate(line.economicDate, locale)}
            </span>
            {line.entryStatus === "REJECTED" && (
              <span className="text-xs">
                {t(line.reason === null ? "maintenance.detail.costRejected" : "maintenance.detail.costRejectedBy", {
                  who: line.rejectedBy.displayName ?? t("history.actor.unknown"),
                  reason: line.reason ?? "",
                })}
              </span>
            )}
          </span>
          {/* SIGNED minor units — a reversal's line subtracts, and the sign is
              the only thing that says so. */}
          <span
            className={cn(
              "tabular-nums whitespace-nowrap",
              line.entryStatus === "REJECTED" && "text-muted-foreground line-through",
            )}
          >
            {formatMoney(line.amountMinor, { currency: line.currency, locale })}
          </span>
        </li>
      ))}
      {otherBranchesMinor !== 0 && (
        <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-md bg-foreground/[0.035] px-3 py-2">
          <span className="text-xs text-muted-foreground">{t("maintenance.detail.otherBranchesCost")}</span>
          <span className="tabular-nums whitespace-nowrap">
            {formatMoney(otherBranchesMinor, { currency, locale })}
          </span>
        </li>
      )}
    </ul>
  );
}

/**
 * A work order's costs as one list that adds up to its actual cost: the posted
 * lines, those awaiting review (the actual cost counts them, #81, #612), and
 * the sum booked in other branches (#643). Refused ones close the list, struck
 * through: they count for nothing. Render only when the read sent the
 * lines (`costLines` is null for a reader who may not see them).
 */
export function WorkOrderCosts({ detail, locale }: { detail: WorkOrderDetail; locale: string }) {
  const { t } = useTranslation();
  const lines = [
    ...(detail.costLines ?? []),
    ...(detail.pendingCostLines ?? []),
    ...(detail.refusedCostLines ?? []),
  ];
  const otherBranchesMinor = detail.otherBranchesCostMinor ?? 0;
  if (lines.length === 0 && otherBranchesMinor === 0) {
    return <p className="text-sm text-muted-foreground">{t("maintenance.detail.costLinesEmpty")}</p>;
  }
  return (
    <>
      <CostLines lines={lines} otherBranchesMinor={otherBranchesMinor} currency={detail.currency} locale={locale} />
      <CostReceipts lines={lines} />
    </>
  );
}

/** The actual cost before the repair is finished: what is recorded so far, and whether it still waits for a yes. */
export function CostSoFar({
  detail,
  locale,
  none,
}: {
  detail: WorkOrderDetail | undefined;
  locale: string;
  /** What reads when nothing is recorded. */
  none: ReactNode;
}) {
  const { t } = useTranslation();
  const counted = detail?.costLines ?? [];
  const waiting = detail?.pendingCostLines ?? [];
  const otherBranchesMinor = detail?.otherBranchesCostMinor ?? 0;
  if (detail === undefined || (counted.length === 0 && waiting.length === 0 && otherBranchesMinor === 0)) return none;
  const minor = [...counted, ...waiting].reduce((sum, line) => sum + line.amountMinor, otherBranchesMinor);
  const allWaiting = counted.length === 0 && otherBranchesMinor === 0;
  return t(allWaiting ? "maintenance.detail.costToApprove" : "maintenance.detail.costSoFar", {
    amount: formatMoney(minor, { currency: detail.currency, locale }),
  });
}

/** The actions the work order's own status allows, filtered by what the role may do. */
function SheetActions({
  detail,
  permissions,
  assetUnavailable,
  money,
  onAction,
}: {
  detail: WorkOrderDetail;
  permissions: WorkOrderSheetPermissions;
  /** Only a grounded asset has anything to release. */
  assetUnavailable: boolean;
  money: WorkOrderMoneyShown;
  onAction: (dialog: MaintenanceDialog) => void;
}) {
  const label = useCommandLabel();
  const me = useMeContext();
  const workOrder = workOrderRefOf(detail);

  const buttons: ReactNode[] = [];
  const action = (
    key: string,
    label: string,
    dialog: MaintenanceDialog,
    variant: "default" | "outline" | "destructive" = "default",
  ) =>
    buttons.push(
      <Button
        key={key}
        type="button"
        variant={variant}
        onClick={() => onAction(dialog)}
      >
        {label}
      </Button>,
    );
  const decide = (
    decision: WorkOrderDecision,
    label: string,
    variant: "default" | "outline" | "destructive" = "default",
  ) => action(decision, label, { kind: "decide-work-order", decision, workOrder }, variant);

  // Nobody decides what they sent (MAKER_CANNOT_APPROVE): the line above names who does.
  const maker =
    detail.status === "SUBMITTED" ? detail.createdBy : detail.status === "COMPLETION_SUBMITTED" ? detail.completedBy : null;
  const decides = permissions.approve && maker?.principalId !== me?.principalId;

  switch (detail.status) {
    case "SUBMITTED":
      if (decides) {
        decide("approve", label("approve-work-order"));
        decide("reject", label("reject-work-order"), "destructive");
      }
      break;
    case "APPROVED":
      if (permissions.manage) {
        action("complete", label("complete-work-order"), { kind: "complete", workOrder });
      }
      break;
    case "COMPLETION_SUBMITTED":
      if (decides) {
        decide("approve-completion", label("approve-work-order-closure"));
        decide("reject-completion", label("reject-work-order-completion"), "destructive");
      }
      break;
    case "COMPLETED":
      if (permissions.release && assetUnavailable) {
        action("release", label("release-asset-to-service"), { kind: "release", subject: { kind: "work-order", workOrder } });
      }
      if (permissions.approve && detail.sentBack === null) {
        action("not-repaired", label("report-repair-not-fixed"), { kind: "not-repaired", workOrder }, "outline");
      }
      break;
    case "REJECTED":
    case "CANCELLED":
      break;
  }

  // Whoever can refuse it has no use for a second way to stop it; its maker can still withdraw it.
  const refuses = decides && maker !== null;
  if (
    (detail.status === "SUBMITTED" ||
      detail.status === "APPROVED" ||
      detail.status === "COMPLETION_SUBMITTED") &&
    permissions.manage &&
    !refuses
  ) {
    action(
      "cancel",
      label("cancel-work-order"),
      { kind: "cancel", workOrder },
      "destructive",
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {buttons}
      <PrintButton build={async (context) => (await workOrderPapers()).workOrderPaper(detail, money, context)} />
    </div>
  );
}

function LabelledText({ label, text }: { label: string; text: string | null | undefined }) {
  if (text == null || text === "") return null;
  return (
    <div>
      <h3 className="text-xs text-muted-foreground">{label}</h3>
      <p className="mt-1 text-sm">{text}</p>
    </div>
  );
}

/**
 * One work order's whole story, opened from its row. The chronologie and the
 * cost lines are what the detail read adds; everything else is on both reads,
 * and `header` below decides which copy is on screen.
 */
export function WorkOrderSheet({
  row,
  issues,
  permissions,
  money,
  onAction,
}: {
  row: WorkOrderListItem;
  /** Signalements already loaded by the screen — where availability is published. */
  issues: readonly IssueListItem[];
  permissions: WorkOrderSheetPermissions;
  /** Which amounts this reader sees: the estimate (#640), the actual cost (#328, #390). */
  money: WorkOrderMoneyShown;
  onAction: (dialog: MaintenanceDialog) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const detailQuery = useWorkOrder(row.id);
  const detail = detailQuery.data;

  /**
   * The detail read is the live copy; `row` is a snapshot the table handed the
   * drawer when it opened and never revises — activating a row copies the
   * object into the viewer's own state (`data-table.tsx`), so a command
   * committed from inside this sheet leaves it describing the work order as it
   * was. Falling back to it only until the detail lands keeps the sheet from
   * opening blank without letting it go stale afterwards: declaring a closure
   * has to move the status pill and the actual cost, not just the timeline.
   */
  const header: WorkOrderListItem = detail ?? row;

  const linkedIssue =
    header.issue === null
      ? undefined
      : issues.find((issue) => issue.id === header.issue?.id);
  const problemOpen =
    linkedIssue === undefined ? isActiveWorkOrder(header.status) : linkedIssue.status === "OPEN";
  const safetyCritical = header.issue?.safetyCritical === true && problemOpen;
  const offTheRoad = linkedIssue?.assetUnavailable === true;
  // While the vehicle stands, say who puts it back: never whoever did the repair.
  const whoReleases = useRepairStepText(offTheRoad ? "release" : null, {
    assetId: header.asset.id,
    makerId: header.completedBy?.principalId,
  });
  const stage = STAGE_OF[header.status] ?? null;
  const whoActs = useRepairStepText(stage, {
    assetId: header.asset.id,
    makerId: stage === "authorization" ? header.createdBy.principalId : header.completedBy?.principalId,
  });

  return (
    <div className="flex flex-col gap-5">
      {header.status !== "REJECTED" && <RepairSteps facts={workOrderFacts(header)} />}
      <WorkOrderRefusal workOrder={header} />
      {header.sentBack !== null && header.issue !== null && (
        <SentBackNote sentBack={header.sentBack} issueId={header.issue.id} />
      )}

      {/* Availability, not lifecycle status: a grounded truck stays IN_SERVICE
          and only a release re-opens the interval (§3.4). */}
      {offTheRoad && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <TriangleAlert
            className="mt-0.5 size-4 shrink-0 text-destructive"
            aria-hidden
          />
          <span>
            <span className="block font-semibold text-destructive">
              {t("maintenance.detail.unavailableTitle")}
            </span>
            {whoReleases !== undefined && <span className="block text-muted-foreground">{whoReleases}</span>}
          </span>
        </div>
      )}
      <StillUnderWarrantyNote assetId={header.asset.id} />

      <Facts
        facts={[
          [
            t("maintenance.workOrders.columns.asset"),
            <span key="asset" className="tabular-nums">
              {header.asset.assetCode}
            </span>,
          ],
          [t("maintenance.workOrders.columns.branch"), header.branch.name],
          // Costs the read withheld (#390, #640) are left out, not called unrecorded.
          ...(!money.estimate
            ? []
            : ([
                [
                  t("maintenance.workOrders.columns.expectedCost"),
                  header.expectedCostMinor === null ? (
                    <NotRecorded />
                  ) : (
                    formatMoney(header.expectedCostMinor, { currency: header.currency, locale })
                  ),
                ],
              ] satisfies [string, ReactNode][])),
          ...(!money.actual
            ? []
            : ([
                [
                  t("maintenance.workOrders.columns.actualCost"),
                  header.actualCostMinor === null ? (
                    <CostSoFar detail={detail} locale={locale} none={<NotRecorded />} />
                  ) : (
                    formatMoney(header.actualCostMinor, { currency: header.currency, locale })
                  ),
                ],
              ] satisfies [string, ReactNode][])),
          [
            t("maintenance.fields.issue"),
            header.issue === null ? (
              t("maintenance.create.noProblem")
            ) : (
              <span key="issue" className="flex flex-wrap items-center gap-1.5">
                <span>{linkedIssue?.description ?? t("maintenance.detail.linkedIssue")}</span>
                {linkedIssue !== undefined && (
                  <RepairStepBadge facts={problemFacts(linkedIssue)} />
                )}
                {safetyCritical && (
                  <StatusBadge tone="danger" icon={ShieldAlert}>
                    {t("maintenance.issues.safetyCritical")}
                  </StatusBadge>
                )}
              </span>
            ),
          ],
        ]}
      />

      <LabelledText label={t("maintenance.fields.summary")} text={detail?.summary} />
      <LabelledText label={t("maintenance.fields.cancelReason")} text={detail?.cancelReason} />

      {whoActs !== undefined && (
        <p className="flex items-start gap-2 text-sm">
          <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          {whoActs}
        </p>
      )}

      {detail !== undefined && (
        <SheetActions
          detail={detail}
          permissions={permissions}
          assetUnavailable={offTheRoad}
          money={money}
          onAction={onAction}
        />
      )}

      <div>
        <h3 className="mb-3 text-sm font-semibold">
          {t("maintenance.detail.chronologie")}
        </h3>
        {detailQuery.isPending ? (
          <LoadingState label={t("maintenance.detail.loading")} rows={2} />
        ) : detailQuery.isError ? (
          <ErrorState
            message={t("maintenance.detail.loadFailed")}
            retryLabel={t("maintenance.retry")}
            onRetry={() => void detailQuery.refetch()}
          />
        ) : (
          <Chronologie events={detail?.chronologie ?? []} />
        )}
      </div>

      {/* Null when the reader may not see work-order costs (#390, #328). */}
      {detail !== undefined && detail.costLines !== null && (
        <div>
          <h3 className="mb-3 text-sm font-semibold">
            {t("maintenance.detail.costLines")}
          </h3>
          <WorkOrderCosts detail={detail} locale={locale} />
        </div>
      )}
      {detail?.settlements?.map((settlement) => (
        <SettlementBlock key={settlement.settlementId} settlement={settlement} about={aboutText({ asset: detail.asset, workOrder: detail })} />
      ))}
    </div>
  );
}
