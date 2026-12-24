import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveSession } from "@/auth/store.js";
import { nextStepSentences } from "@/next-step/next-step-text.js";
import { nextStepQueryOptions, nextStepSearch, type NextStepAsk } from "@/next-step/useNextStep.js";

/**
 * Who acts now on a record that waits, by name and role. Nothing while the
 * answer is unknown, or when it is the reader: the page then shows the button.
 * `useNextStep` keeps the last answer while the next one loads, which on a
 * page would name the people of the record opened before.
 */
export function useWhoActs(ask: Omit<NextStepAsk, "waiting"> | undefined): string | undefined {
  const { t, i18n } = useTranslation();
  const session = useActiveSession();
  const search = ask === undefined ? "" : nextStepSearch({ ...ask, waiting: true });
  const step = useQuery(nextStepQueryOptions(session?.workspaceSlug, search)).data?.steps[0];
  if (step === undefined || step.people.some((person) => person.isYou)) return undefined;
  return nextStepSentences(t, i18n.resolvedLanguage, [step])[0];
}
