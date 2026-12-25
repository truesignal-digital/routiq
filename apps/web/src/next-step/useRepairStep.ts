import type { NextStep, NextStepCommand, NextStepKind } from "@routiq/contracts";
import { useTranslation } from "react-i18next";
import { nextStepSentences, whoText } from "./next-step-text.js";
import { isYours, useCurrentStep } from "./useCurrentStep.js";

/** Where a repair stands: planning it, approving it, doing it, approving the finished work, letting the vehicle go. */
export type RepairStage = "planning" | "authorization" | "completion" | "signOff" | "release";

const STAGES: Record<RepairStage, { after: NextStepCommand; kind: NextStepKind; waiting?: true; vehicleStops?: true }> = {
  planning: { after: "report-issue", kind: "PLAN_REPAIR" },
  authorization: { after: "create-work-order", kind: "DECIDE_WORK_ORDER", waiting: true },
  completion: { after: "approve-work-order", kind: "REPAIR" },
  signOff: { after: "complete-work-order", kind: "DECIDE_WORK_ORDER_CLOSURE", waiting: true },
  release: { after: "approve-work-order-closure", kind: "RELEASE", vehicleStops: true },
};

export interface RepairFacts {
  assetId: string;
  /** Who may not take this step: the maker of what waits, or whoever did the repair. */
  makerId?: string | null | undefined;
}

export function useRepairStep(stage: RepairStage | null, { assetId, makerId }: RepairFacts): NextStep | undefined {
  const { kind, ...ask } = STAGES[stage ?? "planning"];
  return useCurrentStep(stage === null ? undefined : { ...ask, assetId, makerId: makerId ?? undefined }, kind);
}

/** "Boris N. (Administrator) has to approve it."; nothing while unknown, or when it is the reader. */
export function useRepairStepText(stage: RepairStage | null, facts: RepairFacts): string | undefined {
  const { t, i18n } = useTranslation();
  const step = useRepairStep(stage, facts);
  if (step === undefined || isYours(step)) return undefined;
  return nextStepSentences(t, i18n.resolvedLanguage, [step])[0];
}

/**
 * Who a sentence about the vehicle names: the people when they are known, the
 * reader as "you", else the job ("a manager"). `people` rules the verb, 0 for the reader.
 */
export function useRepairWho(stage: RepairStage | null, facts: RepairFacts): { who: string; people: number } {
  const { t, i18n } = useTranslation();
  const step = useRepairStep(stage, facts);
  if (step === undefined || step.people.length === 0) {
    const job = stage === "completion" || stage === "planning" ? "workshop" : "manager";
    return { who: t(`vehicle.status.who.${job}`), people: 1 };
  }
  if (isYours(step)) return { who: t("vehicle.status.who.you"), people: 0 };
  return { who: whoText(t, i18n.resolvedLanguage, step), people: Math.max(step.others, 1) };
}
