import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CommandResult } from "@routiq/contracts";
import type { CommandFormDone } from "@/components/command-form.js";
import { commandSuccessText, notifyCommandSuccess, type NotifyNamespace } from "@/lib/notify.js";
import { useActiveSession } from "../auth/store.js";
import { needsSomebodyElse, nextStepSentences, stepsLeft } from "./next-step-text.js";
import { loadNextStep, type NextStepAsk } from "./useNextStep.js";

export interface Announcement {
  namespace: NotifyNamespace;
  message: string;
  outcome: CommandResult;
  extraLines?: readonly string[] | undefined;
  /** The same ask the form's line showed. Without one, the toast. */
  next?: NextStepAsk | undefined;
}

/**
 * Says that a command committed. When somebody else acts next the form stays
 * open and names them, because a toast leaves before a new user has read it;
 * otherwise it is the toast. `announce` answers whether the form stays.
 */
export function useAnnounce() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [done, setDone] = useState<CommandFormDone>();

  async function announce({ namespace, message, outcome, extraLines = [], next }: Announcement): Promise<boolean> {
    const answer = next === undefined ? undefined : await loadNextStep(queryClient, session?.workspaceSlug, next);
    const steps = stepsLeft(answer?.steps ?? [], outcome);
    const sentences = nextStepSentences(t, i18n.resolvedLanguage, steps);
    if (!needsSomebodyElse(steps)) {
      notifyCommandSuccess(namespace, message, outcome.warnings, { extraLines: [...extraLines, ...sentences] });
      return false;
    }
    const { title, lines } = commandSuccessText(namespace, message, outcome.warnings, extraLines);
    setDone({
      title,
      body: (
        <>
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p className="mt-3 font-semibold">{t("nextStep.title")}</p>
          {sentences.map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
        </>
      ),
    });
    return true;
  }

  return { done, announce };
}
