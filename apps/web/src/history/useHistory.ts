import { useInfiniteQuery } from "@tanstack/react-query";
import type { HistoryEntityType, HistoryListResponse } from "@routiq/contracts";
import { sessionStore, useActiveSession } from "../auth/store.js";

export interface HistoryAsk {
  person?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** With the records linked to this one: a repair's parts and cost, a trip's expenses. */
  story?: boolean;
  limit?: number;
}

async function fetchHistory(
  entityType: HistoryEntityType,
  entityId: string,
  { person, from, to, story, limit }: HistoryAsk,
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<HistoryListResponse> {
  const token = sessionStore.getToken();
  if (token === undefined) throw new Error("AUTH_REQUIRED");
  const search = new URLSearchParams();
  const asked = { person, from, to, story: story === true ? "true" : undefined, limit: limit?.toString(), cursor };
  for (const [key, value] of Object.entries(asked)) if (value !== undefined && value !== "") search.set(key, value);
  const query = search.toString();
  const response = await fetch(`/v1/history/${entityType}/${entityId}${query === "" ? "" : `?${query}`}`, {
    headers: { authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok) throw new Error(`HISTORY_${response.status}`);
  return (await response.json()) as HistoryListResponse;
}

/** One record's history, newest first. Mount it where the history shows, so an unopened one costs nothing. */
export function useHistory(entityType: HistoryEntityType, entityId: string, ask: HistoryAsk = {}) {
  const session = useActiveSession();
  const key = ["ws", session?.workspaceSlug, "history", entityType, entityId];
  return useInfiniteQuery({
    queryKey: [...key, ask],
    enabled: session !== undefined,
    // A filter keeps the lines it narrows on screen until the narrowed ones arrive.
    placeholderData: (previous, query) => (query?.queryKey[4] === entityId ? previous : undefined),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: HistoryListResponse) => last.nextCursor ?? undefined,
    queryFn: ({ signal, pageParam }) => fetchHistory(entityType, entityId, ask, pageParam, signal),
  });
}
