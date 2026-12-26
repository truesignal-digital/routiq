import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CommandResult, NextStep } from "@routiq/contracts";
import type { CommandFormDone } from "@/components/command-form.js";
import { commandSuccessText, notifyCommandSuccess, type NotifyNamespace, type NotifyValues } from "@/lib/notify.js";
import { useActiveSession } from "../auth/store.js";
import { needsSomebodyElse, stepsLeft, whatComesNext } from "./next-step-text.js";
import { loadNextStep, type NextStepAsk } from "./useNextStep.js";

export interface Announcement {
  namespace: NotifyNamespace;
  message: string;
  values?: NotifyValues | undefined;
  outcome: CommandResult;
  extraLines?: readonly string[] | undefined;
  /** The same ask the form's line showed. Without one, the toast. */
  next?: NextStepAsk | undefined;
  /** What the reader does next themselves, offered as a button once it is saved. */
  followUp?: ((steps: readonly NextStep[]) => CommandFormDone["action"]) | undefined;
}

/**
 * Says that a command committed. When somebody else acts next the form stays
 * open and names them, because a toast leaves before a new user has read it;
 * it stays too when the next act is the reader's own and has a button here.
 * Otherwise it is the toast. `announce` answers whether the form stays.
 */
export function useAnnounce() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const session = useActiveSession();
  const [done, setDone] = useState<CommandFormDone>();

  async function announce({ namespace, message, values = {}, outcome, extraLines = [], next, followUp }: Announcement): Promise<boolean> {
    const answer = next === undefined ? undefined : await loadNextStep(queryClient, session?.workspaceSlug, next);
    const steps = stepsLeft(answer?.steps ?? [], outcome);
    const sentences =
      next === undefined || steps.length === 0 ? [] : whatComesNext(t, i18n.resolvedLanguage, next.after, steps);
    const action = followUp?.(steps);
    if (!needsSomebodyElse(steps) && action === undefined) {
      notifyCommandSuccess(namespace, message, outcome.warnings, { values, extraLines: [...extraLines, ...sentences] });
      return false;
    }
    const { title, lines } = commandSuccessText(namespace, message, outcome.warnings, extraLines, values);
    setDone({
      title,
      action,
      body: (
        <>
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {sentences.length > 0 && <p className="mt-3 font-semibold">{t("nextStep.title")}</p>}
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
