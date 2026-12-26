import { useTranslation } from "react-i18next";
import { nextStepSentences } from "@/next-step/next-step-text.js";
import { isYours, useCurrentStep } from "@/next-step/useCurrentStep.js";
import type { NextStepAsk } from "@/next-step/useNextStep.js";

/**
 * Who acts now on a record that waits, by name and role. Nothing while the
 * answer is unknown, or when it is the reader: the page then shows the button.
 */
export function useWhoActs(ask: Omit<NextStepAsk, "waiting"> | undefined): string | undefined {
  const { t, i18n } = useTranslation();
  const step = useCurrentStep(ask === undefined ? undefined : { ...ask, waiting: true });
  if (step === undefined || isYours(step)) return undefined;
  return nextStepSentences(t, i18n.resolvedLanguage, [step])[0];
}
