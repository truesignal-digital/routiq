import { useQuery } from "@tanstack/react-query";
import { sessionStore, useActiveSession } from "../auth/store.js";
import type { PeriodsResponse } from "@routiq/contracts";

export async function fetchPeriods(
  token: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<PeriodsResponse> {
  const response = await fetchImpl("/v1/finance/periods", {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`PERIODS_${response.status}`);
  return (await response.json()) as PeriodsResponse;
}

export function usePeriods(enabled = true) {
  const session = useActiveSession();
  return useQuery({
    queryKey: ["ws", session?.workspaceSlug, "finance", "periods"],
    enabled: enabled && session !== undefined,
    queryFn: ({ signal }) => {
      const token = sessionStore.getToken();
      if (token === undefined) throw new Error("AUTH_REQUIRED");
      return fetchPeriods(token, signal);
    },
  });
}

/**
 * Whether an entry dated `economicDate` (YYYY-MM-DD) would wait instead of
 * posting: its month is locked, and so is the current month it would otherwise
 * post late into (the server's `resolvePostingPeriod`). Unknown periods read
 * as not locked; a guess would be worse than silence.
 */
export function postingWaitsForReopen(periods: PeriodsResponse | undefined, economicDate: string): boolean {
  if (periods === undefined) return false;
  const locked = (code: string) =>
    periods.periods.some((period) => period.periodCode === code && period.status === "LOCKED");
  return locked(economicDate.slice(0, 7)) && locked(periods.currentPeriodCode);
}

/**
 * The month an entry dated `economicDate` posts into late, when its own month
 * is locked but the current month is open (the server's `resolvePostingPeriod`
 * posts it there). Undefined when it posts in its own month or would wait.
 */
export function latePostingPeriod(periods: PeriodsResponse | undefined, economicDate: string): string | undefined {
  if (periods === undefined) return undefined;
  const locked = (code: string) =>
    periods.periods.some((period) => period.periodCode === code && period.status === "LOCKED");
  const own = economicDate.slice(0, 7);
  if (own === periods.currentPeriodCode || !locked(own) || locked(periods.currentPeriodCode)) return undefined;
  return periods.currentPeriodCode;
}
