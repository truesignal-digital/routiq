import { useQuery } from "@tanstack/react-query";
import type { NextStep, NextStepKind } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { nextStepQueryOptions, nextStepSearch, type NextStepAsk } from "./useNextStep.js";

/**
 * The step a saved record waits at, for a page or a panel. `useNextStep` keeps
 * the last answer while the next one loads, which here would name the people
 * of the record opened before.
 */
export function useCurrentStep(ask: NextStepAsk | undefined, kind?: NextStepKind): NextStep | undefined {
  const session = useActiveSession();
  const search = ask === undefined ? "" : nextStepSearch(ask);
  const steps = useQuery(nextStepQueryOptions(session?.workspaceSlug, search)).data?.steps;
  return kind === undefined ? steps?.[0] : steps?.find((step) => step.kind === kind);
}

export const isYours = (step: NextStep): boolean => step.people.some((person) => person.isYou);
