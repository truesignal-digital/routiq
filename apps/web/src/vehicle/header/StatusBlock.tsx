import { Suspense, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  Ban,
  CircleQuestionMark,
  FileExclamationPoint,
  Hourglass,
  Lock,
  ShieldAlert,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { StatusBlock as RecordStatusBlock, type StatusNote, type StatusTone } from "@/components/status-block.js";
import { Button } from "@/components/ui/button";
import { formatDate, formatRelativeTime, localizedLabel } from "@/lib/format.js";
import { contributes, moduleVehicleStatus } from "@/modules/manifest.js";
import { useWorkOrder } from "@/maintenance/useMaintenance.js";
import { useRepairWho, type RepairStage } from "@/next-step/useRepairStep.js";
import { useVehicle } from "../context.js";
import { RecordNumber } from "@/components/record-number";
import { recordNumberText } from "@/lib/record-number.js";
import {
  completionSignedOff,
  groundingFacts,
  groundingStep,
  situationOf,
  vehicleRecordNumber,
  type GroundedPhase,
  type Situation,
} from "../flow.js";
import type { PanelRef, RoleStep } from "../model.js";
import { LinkButton, useLockText, useStepLabel, withNodes } from "../parts.js";
import { STEP_ICONS } from "../steps.js";

/** Whom each stop waits for. A stop another problem causes waits for that problem, not for a person. */
const PHASE_STAGE: Partial<Record<GroundedPhase, RepairStage>> = {
  awaitingAuthorization: "authorization",
  inProgress: "completion",
  completionSentBack: "completion",
  awaitingSignOff: "signOff",
  awaitingRelease: "release",
  awaitingReleaseSignedOff: "release",
  issueClosedAwaitingRelease: "release",
};

const REPORT_MAX = 140;

function truncate(text: string): string {
  return text.length > REPORT_MAX ? `${text.slice(0, REPORT_MAX - 1).trimEnd()}…` : text;
}

/**
 * One sentence that says whether the vehicle may be used and what it waits
 * for, the one step this role takes next beside it, and any other hard stop
 * underneath. The report is quoted, never paraphrased into a grammar only
 * English has.
 */
export function VehicleStatusBlock({ now = new Date() }: { now?: Date }) {
  const { t, i18n } = useTranslation();
  const { asset, me, attention, viewer, panel, can, runAction } = useVehicle();
  const stepLabel = useStepLabel();
  const locale = i18n.language;
  // Only the work order's timeline says whether its completion was signed off.
  const grounding = groundingFacts(asset);
  const completed = grounding?.workOrder;
  const completedOrder = useWorkOrder(completed?.status === "COMPLETED" ? completed.id : undefined);
  const situation = situationOf(asset, attention, now, completionSignedOff(completedOrder.data?.chronologie));
  const stage = situation.kind === "grounded" ? (PHASE_STAGE[situation.phase] ?? null) : null;
  const who = useRepairWho(stage, {
    assetId: asset.id,
    takenBy: grounding?.grounded.issue.takenBy,
    makerId:
      stage === "authorization"
        ? completed?.createdBy.principalId
        : stage === "completion"
          ? undefined
          : (completed?.completedBy ?? grounding?.grounded.issue.closedBy)?.principalId,
  });
  const openRef = (ref: PanelRef) => panel.openRecord(ref);

  const refLink = (kind: "work_order" | "issue", id: string | undefined) =>
    id === undefined ? null : (
      <LinkButton onClick={() => openRef({ kind, id })}>
        <RecordNumber>{recordNumberText(t, kind, vehicleRecordNumber(asset, attention, id) ?? null)}</RecordNumber>
      </LinkButton>
    );

  let tone: StatusTone = "neutral";
  let Icon: LucideIcon = CircleQuestionMark;
  let lead = "";
  let follow: ReactNode = null;
  const notes: StatusNote[] = [];

  switch (situation.kind) {
    case "grounded":
      // Amber, not red, once the repair is done and only the release is left (#92).
      tone = situation.repaired ? "waiting" : "critical";
      Icon = situation.repaired ? Hourglass : ShieldAlert;
      lead = situation.repaired
        ? t("vehicle.status.repairedLead", who)
        : t("vehicle.status.grounded.lead", {
            days: situation.days,
            report: truncate(situation.report),
          });
      follow = withNodes(
        (slots) =>
          situation.repaired
            ? t("vehicle.status.repairedFollow", {
                ...slots,
                signedOff: situation.phase === "awaitingReleaseSignedOff" ? "yes" : "no",
              })
            : t(`vehicle.status.grounded.${situation.phase}`, {
                ...slots,
                ...who,
                count: situation.blockedBy?.count ?? 0,
                description: truncate(situation.blockedBy?.description ?? ""),
              }),
        {
          workOrder: refLink("work_order", situation.workOrderId),
          issue: refLink("issue", situation.issueId),
          otherIssue: refLink("issue", situation.blockedBy?.id),
        },
      );
      if (viewer.role === "DRIVER") {
        notes.push({
          key: "doNotDrive",
          icon: Ban,
          body: t("vehicle.status.grounded.doNotDrive"),
        });
      }
      break;
    case "available":
      tone = "success";
      Icon = ShieldCheck;
      lead = t("vehicle.status.available.lead");
      // Trips' field on the vehicle (`vehicle.lastTrip`): with the module off the
      // sentence says nothing about trips.
      if (situation.lastTripAt !== null && contributes("fields", "vehicle.lastTrip", viewer.enabledModules)) {
        follow = t("vehicle.status.available.lastTrip", {
          lastTrip: formatRelativeTime(situation.lastTripAt, locale),
        });
      }
      break;
    case "notAssessed":
      lead = t("vehicle.status.notAssessed.lead");
      follow = t("vehicle.status.notAssessed.follow");
      break;
    case "registered":
      lead = t("vehicle.status.registered.lead");
      follow = t("vehicle.status.registered.follow", { you: can("commission") ? "yes" : "no" });
      break;
    case "disposed":
      lead = t("vehicle.status.disposed.lead", { status: situation.status });
      follow = t("vehicle.status.disposed.follow");
      break;
  }

  // Other hard stops: an expired document is stated with its date, never as a
  // legal verdict ROUTIQ cannot make.
  for (const item of attention) {
    if (item.code !== "DOCUMENT_EXPIRED" || item.params.expiresAt === undefined) continue;
    const label = localizedLabel(
      { labelFr: item.params.documentTypeLabelFr ?? null, labelEn: item.params.documentTypeLabelEn ?? null },
      locale,
    );
    notes.push({
      key: item.subject.id,
      icon: FileExclamationPoint,
      body: withNodes(
        (slots) =>
          t("vehicle.status.alsoDocumentExpired", {
            ...slots,
            date: formatDate(item.params.expiresAt, locale),
          }),
        {
          document: (
            <LinkButton onClick={() => openRef({ kind: "document", id: item.subject.id })}>
              {label}
            </LinkButton>
          ),
        },
      ),
    });
  }

  const { step, record } = groundingStep(asset, viewer);
  const CommissionIcon = STEP_ICONS.commission;

  const block = (
    <RecordStatusBlock
      tone={tone}
      icon={Icon}
      lead={lead}
      follow={follow}
      notes={notes}
      action={
        situation.kind === "registered" && can("commission") ? (
          <Button className="desktop:h-9" onClick={() => runAction("commission")}>
            <CommissionIcon aria-hidden />
            {stepLabel({ key: "commission" })}
          </Button>
        ) : record === null || step.kind === "none" ? undefined : (
          <StatusAction step={step} record={record} />
        )
      }
      // A phone has one fixed bar, the app's own: the decision stays under its sentence.
      phoneAction="inline"
    />
  );
  const added = moduleVehicleStatus(me.enabledModules);
  if (situation.kind !== "grounded" || added.length === 0) return block;
  return (
    <div className="space-y-3">
      {block}
      {/* Holds the height of a row of steps, so the tabs do not jump when it arrives. */}
      <Suspense fallback={<div className="h-15" aria-hidden />}>
        {added.map((Added, index) => (
          <Added key={index} />
        ))}
      </Suspense>
    </div>
  );
}

function StatusAction({ step, record }: { step: RoleStep; record: PanelRef | null }) {
  const { t } = useTranslation();
  const { asset, attention, panel } = useVehicle();
  const stepLabel = useStepLabel();
  const lockText = useLockText();
  if (record === null || step.kind === "none") return null;

  if (step.kind === "go") {
    const StepIcon = STEP_ICONS[step.step.key];
    return (
      <div className="flex flex-col gap-1.5 md:items-end">
        <Button className="desktop:h-9" onClick={() => panel.openStep(step.step)}>
          <StepIcon aria-hidden />
          {stepLabel(step.step)}
        </Button>
      </div>
    );
  }

  // The sentence beside it already says what the release waits for; it cannot
  // say why this reader, who may release, may not release this one.
  if (step.step.key === "release") {
    return step.lock.key !== "selfReleaseForbidden" ? null : (
      <p className="text-xs text-muted-foreground md:max-w-64 md:text-right">
        <Lock className="mr-1 inline size-3 align-[-1px]" aria-hidden />
        {lockText(step.lock)}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 md:max-w-64 md:items-end">
      <Button variant="outline" className="bg-background desktop:h-9" onClick={() => panel.openRecord(record)}>
        {t("vehicle.status.openRecord", {
          kind: record.kind,
          ref:
            record.kind === "work_order" || record.kind === "issue"
              ? recordNumberText(t, record.kind, vehicleRecordNumber(asset, attention, record.id) ?? null)
              : "",
        })}
        <ArrowRight aria-hidden />
      </Button>
      <p className="text-xs text-muted-foreground md:text-right">
        <Lock className="mr-1 inline size-3 align-[-1px]" aria-hidden />
        {t("vehicle.status.lockedCaption", {
          step: stepLabel(step.step),
          reason: lockText(step.lock),
        })}
      </p>
    </div>
  );
}
