import { queryOptions, useQuery } from "@tanstack/react-query";
import type { PeriodDetailResponse } from "@routiq/contracts";
import { useActiveSession } from "../auth/store.js";
import { authed } from "../lib/list-query.js";

export async function fetchPeriod(
  token: string,
  month: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<PeriodDetailResponse> {
  const response = await fetchImpl(`/v1/finance/periods/${encodeURIComponent(month)}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`PERIOD_${response.status}`);
  const body: unknown = await response.json();
  if (!isPeriodDetail(body)) throw new Error("PERIOD_SHAPE");
  return body;
}

const rows = (value: unknown, check: (row: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(value) &&
  value.every((row: unknown) => typeof row === "object" && row !== null && check(row as Record<string, unknown>));

export function isPeriodDetail(value: unknown): value is PeriodDetailResponse {
  if (typeof value !== "object" || value === null) return false;
  const month = value as Partial<Record<keyof PeriodDetailResponse, unknown>>;
  return (
    [month.periodCode, month.currentPeriodCode, month.currency].every((text) => typeof text === "string") &&
    (month.status === "OPEN" || month.status === "LOCKED") &&
    [
      month.rowVersion,
      month.entryCount,
      month.revenueMinor,
      month.expenseMinor,
      month.profitMinor,
      month.readableEntryCount,
      month.otherCurrencyEntries,
      month.waitingCount,
      month.receiptsMissingCount,
    ].every((number) => typeof number === "number") &&
    rows(
      [month.elsewhere],
      (row) => typeof row["waitingCount"] === "number" && typeof row["receiptsMissingCount"] === "number",
    ) &&
    rows(
      month.categories,
      (row) =>
        typeof row["code"] === "string" &&
        typeof row["expenseMinor"] === "number" &&
        rows(row["cancels"], (cancel) => typeof cancel["datedMonth"] === "string"),
    ) &&
    rows(
      month.late,
      (row) =>
        typeof row["datedMonth"] === "string" &&
        typeof row["postedMonth"] === "string" &&
        typeof row["entryCount"] === "number",
    ) &&
    rows(
      month.events,
      (row) =>
        (row["kind"] === "CLOSED" || row["kind"] === "REOPENED") &&
        typeof row["occurredAt"] === "string" &&
        typeof row["actor"] === "object" &&
        row["actor"] !== null,
    )
  );
}

/** One accounting month opened (#890). Under the months' key, so closing or reopening refreshes both. */
export function usePeriod(month: string, enabled: boolean) {
  const session = useActiveSession();
  const options = periodQueryOptions(session?.workspaceSlug, month);
  return useQuery({ ...options, enabled: enabled && session !== undefined });
}

export function periodQueryOptions(workspaceSlug: string | undefined, month: string) {
  return queryOptions({
    queryKey: ["ws", workspaceSlug, "finance", "periods", month],
    enabled: workspaceSlug !== undefined,
    queryFn: authed((token, signal) => fetchPeriod(token, month, signal)),
  });
}
