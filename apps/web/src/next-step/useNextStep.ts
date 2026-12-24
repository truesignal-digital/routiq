import { keepPreviousData, queryOptions, useQuery, type QueryClient } from "@tanstack/react-query";
import {
  NEXT_STEP_KINDS,
  ROLES,
  type NextStep,
  type NextStepQuery,
  type NextStepResponse,
} from "@routiq/contracts";
import { useDebounce } from "@/lib/useDebounce.js";
import { sessionStore, useActiveSession } from "../auth/store.js";

/** What a form knows about the record it is about to send. */
export type NextStepAsk = {
  [Key in keyof NextStepQuery]?: NextStepQuery[Key] | undefined;
} & Pick<NextStepQuery, "after">;

const KINDS: ReadonlySet<string> = new Set(NEXT_STEP_KINDS);
const ROLE_NAMES: ReadonlySet<string> = new Set(ROLES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPerson(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    typeof value["role"] === "string" &&
    ROLE_NAMES.has(value["role"]) &&
    typeof value["isYou"] === "boolean"
  );
}

function isStep(value: unknown): value is NextStep {
  return (
    isRecord(value) &&
    typeof value["kind"] === "string" &&
    KINDS.has(value["kind"]) &&
    Array.isArray(value["people"]) &&
    value["people"].every(isPerson) &&
    typeof value["others"] === "number"
  );
}

export function isNextStepResponse(value: unknown): value is NextStepResponse {
  return isRecord(value) && Array.isArray(value["steps"]) && value["steps"].every(isStep);
}

/** The ask as its query string, so equal asks share one cached answer. */
export function nextStepSearch(ask: NextStepAsk): string {
  const search = new URLSearchParams();
  for (const key of Object.keys(ask).sort()) {
    const value = ask[key as keyof NextStepAsk];
    if (value !== undefined) search.set(key, String(value));
  }
  return search.toString();
}

export async function fetchNextStep(
  token: string,
  search: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<NextStepResponse> {
  const response = await fetchImpl(`/v1/next-step?${search}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`NEXT_STEP_${response.status}`);
  const body: unknown = await response.json();
  if (!isNextStepResponse(body)) throw new Error("NEXT_STEP_SHAPE");
  return body;
}

export function nextStepQueryOptions(workspaceSlug: string | undefined, search: string) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "next-step", search] as const,
    enabled: workspaceSlug !== undefined && search !== "",
    staleTime: 60_000,
    queryFn: ({ signal }) => {
      const token = sessionStore.getToken();
      if (token === undefined) throw new Error("AUTH_REQUIRED");
      return fetchNextStep(token, search, signal);
    },
  });
}

/** Typing an amount asks once it stops moving, not at every digit. */
const TYPING_PAUSE_MS = 400;

/** The last answer, and whether it is still the answer to what the form says now. */
export function useNextStep(ask: NextStepAsk | undefined): (NextStepResponse & { checking: boolean }) | undefined {
  const session = useActiveSession();
  const wanted = ask === undefined ? "" : nextStepSearch(ask);
  const search = useDebounce(wanted, TYPING_PAUSE_MS);
  const { data, isPlaceholderData, isError } = useQuery({
    ...nextStepQueryOptions(session?.workspaceSlug, search),
    placeholderData: keepPreviousData,
  });
  if (wanted === "" || search === "" || data === undefined || isError) return undefined;
  return { steps: data.steps, checking: isPlaceholderData || search !== wanted };
}

/** The record is already saved: a slow line falls back to the toast rather than holding the form. */
const CONFIRM_WAIT_MS = 1_500;

export async function loadNextStep(
  queryClient: QueryClient,
  workspaceSlug: string | undefined,
  ask: NextStepAsk,
): Promise<NextStepResponse | undefined> {
  if (workspaceSlug === undefined) return undefined;
  const late = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), CONFIRM_WAIT_MS));
  const answer = queryClient
    .fetchQuery(nextStepQueryOptions(workspaceSlug, nextStepSearch(ask)))
    .catch(() => undefined);
  return Promise.race([answer, late]);
}
