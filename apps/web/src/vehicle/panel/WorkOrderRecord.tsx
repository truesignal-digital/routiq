import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Printer, TriangleAlert } from "lucide-react";
import type { WorkOrderDetail } from "@routiq/contracts";
import { StillUnderWarrantyNote } from "@/assets/warranties/StillUnderWarrantyNote.js";
import { RecordEntryForm } from "@/finance/RecordEntryForm.js";
import { aboutText } from "@/finance/payments/PaymentForm.js";
import { SettlementBlock } from "@/finance/payments/SettlementBlock.js";
import { formatDateTime, formatMoney } from "@/lib/format.js";
import { cn } from "@/lib/utils";
import {
  CancelWorkOrderForm,
  CompleteWorkOrderForm,
  ReleaseForm,
  WorkOrderDecisionForm,
  type WorkOrderRef,
} from "@/maintenance/MaintenanceDialogs.js";
import { Chronologie, CostSoFar, WorkOrderCosts } from "@/maintenance/WorkOrderSheet.js";
import { isActiveWorkOrder } from "@/maintenance/status.js";
import { useWorkOrder } from "@/maintenance/useMaintenance.js";
import { useRepairStepText } from "@/next-step/useRepairStep.js";
import { WorkOrderRefusal } from "@/maintenance/WorkOrderRefusal.js";
import { NotRepairedForm } from "@/maintenance/NotRepairedForm.js";
import { personOnRepair, workOrderFacts } from "@/maintenance/repair-progress.js";
import { RepairSteps } from "@/maintenance/RepairSteps.js";
import { SentBackNote } from "@/maintenance/SentBackNote.js";
import { useVehicle, type PanelForm } from "../context.js";
import { groundingFacts, situationOf, workOrderSteps, workOrderWaiting } from "../flow.js";
import { recordNumberText } from "@/lib/record-number.js";
import { DetailHeader, DetailSection, FactList, Note, SafetyMark } from "../parts.js";
import {
  PanelFooter,
  PanelLoading,
  PanelMissing,
  useFormHost,
} from "./shared.js";
import { RecordHistorySheet } from "@/components/record-history-sheet.js";
import { usePrint } from "@/print/usePrint.js";
import { contributes } from "@/modules/manifest.js";
import { WorkOrderParts } from "@/stock/Issues.js";
import { IssuePartsForm } from "@/stock/IssuePartsForm.js";
import { canIssueStock, canReadStock } from "@/stock/permissions.js";
import { ReturnPartsForm, type ReturnableIssue } from "@/stock/ReturnPartsForm.js";
import { workOrderPapers } from "@/maintenance/papers.js";

export function WorkOrderRecord({ id, form }: { id: string; form: PanelForm | undefined }) {
  const { t, i18n } = useTranslation();
  const { asset, attention, viewer, panel, gates } = useVehicle();
  const query = useWorkOrder(id);
  const print = usePrint();
  const [returning, setReturning] = useState<ReturnableIssue | undefined>(undefined);
  const host = useFormHost(t("vehicle.panel.workOrderTitle", { ref: recordNumberText(t, "work_order", query.data?.number) }));
  const locale = i18n.language;
  const grounding = groundingFacts(asset);
  const isGrounding = grounding?.workOrder?.id === id;
  // Another safety-critical problem blocks the release, whoever signs it (#588).
  const others = isGrounding ? (grounding?.grounded.otherOpenSafetyIssues ?? []) : [];
  const [otherIssue] = others;
  const waiting =
    query.data === undefined ? null : workOrderWaiting(query.data.status, isGrounding, otherIssue !== undefined);
  const whoActs = useRepairStepText(waiting === "otherSafetyIssue" ? null : waiting, {
    assetId: asset.id,
    takenBy: query.data && personOnRepair(query.data),
    makerId: (waiting === "authorization" ? query.data?.createdBy : query.data?.completedBy)?.principalId,
  });

  if (query.isPending) return <PanelLoading />;
  if (query.isError || query.data === undefined) return <PanelMissing onRetry={() => void query.refetch()} />;
  const wo = query.data;
  if (wo.asset.id !== asset.id) return <PanelMissing />;

  const steps = workOrderSteps(wo, viewer, grounding);
  const onIt = wo.status === "APPROVED" ? personOnRepair(wo) : null;

  if (form !== undefined) {
    return <WorkOrderForm stepKey={form.key} wo={wo} host={host} />;
  }
  // role-config: Stock's "Parts from the store", while Stock is on (#758).
  const showParts =
    contributes("fields", "workOrder.stockParts", viewer.enabledModules) && canReadStock(viewer.role);
  const mayIssue = canIssueStock(viewer.role);

  const otherIssueParams =
    otherIssue === undefined ? undefined : { count: others.length, description: otherIssue.description };
  const actor = (name: string | null) => name ?? t("history.actor.unknown");
  // The vehicle header's own test, so the panel and the header never disagree on one screen.
  const situation = situationOf(asset, attention, new Date());
  const repaired = situation.kind === "grounded" && situation.repaired;

  return (
    <>
      <DetailHeader
        eyebrow={t("vehicle.panel.workOrderEyebrow", { ref: recordNumberText(t, "work_order", wo.number) })}
        title={wo.description}
        meta={wo.issue?.safetyCritical === true && isActiveWorkOrder(wo.status) ? <SafetyMark /> : undefined}
      />
      <div className="space-y-6 p-4">
        {wo.status !== "REJECTED" && <RepairSteps facts={workOrderFacts(wo)} />}
        <WorkOrderRefusal workOrder={wo} />
        {wo.sentBack !== null && wo.issue !== null && <SentBackNote sentBack={wo.sentBack} issueId={wo.issue.id} />}
        {wo.issue !== null && (
          <button
            type="button"
            onClick={() => panel.openRecord({ kind: "issue", id: wo.issue?.id ?? "" })}
            className="flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
          >
            <TriangleAlert
              className={cn(
                "mt-0.5 size-4 shrink-0",
                wo.issue.safetyCritical ? "text-destructive" : "text-warning-foreground",
              )}
              aria-hidden
            />
            <span className="min-w-0 flex-1 text-sm font-medium">
              {t("vehicle.panel.fromProblem", { ref: recordNumberText(t, "issue", wo.issue.number) })}
            </span>
            <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        )}
        {isGrounding && (
          <Note tone={repaired ? "warning" : "danger"}>
            {wo.status !== "COMPLETED"
              ? t("vehicle.panel.keepsGrounded")
              : otherIssueParams === undefined
                ? t("vehicle.panel.keepsGroundedUntilRelease")
                : t("vehicle.panel.keepsGroundedOtherIssueOpen", otherIssueParams)}
          </Note>
        )}
        {wo.costToCome !== null && (
          <Note tone="warning">
            {wo.costToCome.reason === "INVOICE_PENDING"
              ? t(
                  wo.costToCome.awaitingApproval
                    ? "vehicle.panel.costToCome.invoiceAwaitingApproval"
                    : "vehicle.panel.costToCome.invoicePending",
                )
              : t(
                  wo.costToCome.awaitingApproval
                    ? "vehicle.panel.costToCome.declaredAwaitingApproval"
                    : "vehicle.panel.costToCome.declared",
                  {
                    declared: formatMoney(wo.costToCome.declaredCostMinor, { currency: wo.currency, locale }),
                    recorded: formatMoney(wo.costToCome.recordedCostMinor, { currency: wo.currency, locale }),
                  },
                )}
          </Note>
        )}
        <StillUnderWarrantyNote assetId={asset.id} />

        <FactList
          rows={[
            ...(onIt === null
              ? []
              : ([[t("maintenance.workOrders.columns.takenBy"), actor(onIt.displayName)]] as const)),
            [
              t("vehicle.panel.opened"),
              t("vehicle.panel.atBy", {
                date: formatDateTime(wo.createdAt, locale),
                name: actor(wo.createdBy.displayName),
              }),
            ],
            // Costs a viewer may not read are left out, not shown as blanks.
            ...(!gates.workOrderEstimate
              ? []
              : ([
                  [
                    t("vehicle.panel.expectedCost"),
                    wo.expectedCostMinor === null
                      ? t("vehicle.maintenance.noEstimate")
                      : formatMoney(wo.expectedCostMinor, { currency: wo.currency, locale }),
                  ],
                ] as const)),
            ...(!gates.workOrderCosts
              ? []
              : ([
                  [
                    t("vehicle.panel.actualCost"),
                    wo.actualCostMinor === null
                      ? <CostSoFar key="cost" detail={wo} locale={locale} none={t("vehicle.panel.actualCostLater")} />
                      : wo.costOutcome === "INVOICE_PENDING" && wo.actualCostMinor === 0
                        ? t("vehicle.panel.invoicePending")
                        : formatMoney(wo.actualCostMinor, { currency: wo.currency, locale }),
                  ],
                ] as const)),
            ...(wo.completedAt === null
              ? []
              : ([
                  [
                    t("vehicle.panel.completed"),
                    wo.completedBy === null
                      ? formatDateTime(wo.completedAt, locale)
                      : t("vehicle.panel.atBy", {
                          date: formatDateTime(wo.completedAt, locale),
                          name: actor(wo.completedBy.displayName),
                        }),
                  ],
                ] as const)),
          ]}
        />

        {wo.summary !== null && (
          <DetailSection title={t("vehicle.panel.whatWasDone")}>
            <p className="text-sm">{wo.summary}</p>
          </DetailSection>
        )}
        {wo.cancelReason !== null && (
          <DetailSection title={t("vehicle.panel.reason")}>
            <p className="text-sm">{wo.cancelReason}</p>
          </DetailSection>
        )}

        {/* Null when the reader may not see work-order costs (#390, #328). */}
        {wo.costLines !== null && (
          <DetailSection title={t("vehicle.panel.costs")}>
            <WorkOrderCosts detail={wo} locale={locale} />
          </DetailSection>
        )}
        {wo.settlements?.map((settlement) => (
          <SettlementBlock key={settlement.settlementId} settlement={settlement} about={aboutText({ asset: wo.asset, workOrder: wo })} />
        ))}

        {showParts && (
          <DetailSection title={t("stock.issues.workOrderTitle")}>
            <WorkOrderParts
              workOrder={{ id: wo.id, number: wo.number, open: wo.status === "APPROVED" }}
              onIssue={mayIssue ? () => panel.openStep({ key: "issue-stock", record: { kind: "work_order", id: wo.id } }) : undefined}
              onReturn={mayIssue ? setReturning : undefined}
            />
          </DetailSection>
        )}

        <DetailSection title={t("maintenance.detail.chronologie")}>
          <Chronologie events={wo.chronologie} />
        </DetailSection>
        <div>
          <RecordHistorySheet entityType="work_order" entityId={wo.id} />
        </div>
      </div>
      <PanelFooter
        steps={steps}
        waiting={waiting === null ? null : t(`vehicle.panel.waitingOn.${waiting}`, otherIssueParams ?? {})}
        who={whoActs}
        extra={[
          {
            key: "print",
            label: t("common.print"),
            icon: Printer,
            onSelect: () =>
              print(async (context) =>
                (await workOrderPapers()).workOrderPaper(
                  wo,
                  { estimate: gates.workOrderEstimate, actual: gates.workOrderCosts },
                  context,
                ),
              ),
          },
        ]}
        onStep={panel.openStep}
      />
      {returning !== undefined && (
        <ReturnPartsForm key={returning.id} issue={returning} onDismiss={() => setReturning(undefined)} />
      )}
    </>
  );
}

function WorkOrderForm({
  stepKey,
  wo,
  host,
}: {
  stepKey: string;
  wo: WorkOrderDetail;
  host: ReturnType<typeof useFormHost>;
}) {
  const { t } = useTranslation();
  const { asset, pinnedLabel, refresh, panel } = useVehicle();
  const ref: WorkOrderRef = {
    id: wo.id,
    number: wo.number,
    assetId: wo.asset.id,
    status: wo.status,
    issueId: wo.issue?.id ?? null,
    rowVersion: wo.rowVersion,
  };
  const common = { surface: "panel" as const, back: host.back, onDone: host.onDone, onDismiss: host.onDismiss };

  switch (stepKey) {
    case "approve-work-order":
      return <WorkOrderDecisionForm {...common} workOrder={ref} decision="approve" />;
    case "reject-work-order":
      return <WorkOrderDecisionForm {...common} workOrder={ref} decision="reject" />;
    case "approve-completion":
      return <WorkOrderDecisionForm {...common} workOrder={ref} decision="approve-completion" />;
    case "reject-completion":
      return <WorkOrderDecisionForm {...common} workOrder={ref} decision="reject-completion" />;
    case "report-not-repaired":
      return <NotRepairedForm {...common} workOrder={ref} refusal={false} />;
    case "complete-work-order":
      return <CompleteWorkOrderForm {...common} workOrder={ref} />;
    case "cancel-work-order":
      return <CancelWorkOrderForm {...common} workOrder={ref} />;
    case "release":
      return <ReleaseForm {...common} subject={{ kind: "work-order", workOrder: ref }} />;
    case "issue-stock":
      return (
        <IssuePartsForm
          surface="panel"
          back={host.back}
          target={{
            kind: "work-order",
            workOrderId: wo.id,
            label: t("stock.issue.workOrderTarget", {
              number: recordNumberText(t, "work_order", wo.number),
              vehicle: pinnedLabel,
            }),
            branchCode: asset.branch.code,
          }}
          onDone={host.onDone}
          onDismiss={host.onDismiss}
        />
      );
    case "add-cost":
      return (
        <RecordEntryForm
          surface="panel"
          initialDirection="EXPENSE"
          lockDirection
          pinnedAssetId={asset.id}
          pinnedAssetLabel={pinnedLabel}
          link={{ workOrderId: wo.id }}
          lateCost={wo.status === "COMPLETED"}
          defaultBranchCode={asset.branch.code}
          back={host.back}
          onRecorded={() => {
            void refresh();
            panel.closeForm();
          }}
          onDismiss={host.onDismiss}
        />
      );
    default:
      return null;
  }
}
