import { useCallback } from "react";
import { useQueryClient, type FetchQueryOptions, type QueryKey } from "@tanstack/react-query";

/** Reads a record again before it is printed: a paper leaves the office, so it never shows an earlier look. */
export function useFreshRecord() {
  const queryClient = useQueryClient();
  return useCallback(
    <TData, TKey extends QueryKey>(options: Pick<FetchQueryOptions<TData, Error, TData, TKey>, "queryKey" | "queryFn">) =>
      queryClient.fetchQuery({ queryKey: options.queryKey, queryFn: options.queryFn, staleTime: 0 } as FetchQueryOptions<
        TData,
        Error,
        TData,
        TKey
      >),
    [queryClient],
  );
}
